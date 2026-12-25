# Upgrading to v1.3.1

This guide covers upgrades from v1.2.10 and v1.3.0. The steps are the same for both. Scan data, hosts, findings, templates and queues are kept. No volume has to be deleted.

Run the installer once after you update the files. If you run `docker compose up -d` without it, Compose stops with `RABBITMQ_DEFAULT_PASS is required` and leaves the running containers alone.

## What changes

| Area | Before | v1.3.1 |
| --- | --- | --- |
| RabbitMQ login | `guest` / `guest` | User `sirius` with a generated password. The broker creates the user on your existing data and removes `guest`. |
| Ports 5432, 6379, 5672, 15672 | Reachable from the network | Reachable from the Sirius host only (`127.0.0.1`) |
| Port 5174 | Published by `sirius-engine` | No longer published. Nothing used it. |
| Agent TLS files | You had to supply them, by default in `$HOME/.local/state/sirius/` | The installer creates a self-signed pair in `./secrets/`. Your own files keep working. |
| UI login database | Inside the `sirius-ui` container, lost whenever the container was replaced | In the `ui_auth_data` volume |
| CORS default | `*` when `CORS_ALLOWED_ORIGINS` was not set | `http://localhost:3000`. The installer adds the address in `NEXTAUTH_URL`. |

If you come from v1.2.10, expect fewer findings from the built-in network scans. Since v1.3.0 they no longer run the `vulners` script, which sent detected software versions to an outside service and listed every CVE known for that version. The built-in profiles now run the Sirius default checks, which test the target itself. Findings that you already have stay in place.

## Upgrade

Run these commands in your Sirius directory. If you start Sirius with extra Compose files, such as `-f docker-compose.yaml -f docker-compose.prod.yaml`, add the same `-f` options to every `docker compose` command except the installer command.

### 1. Back up

```bash
# Earlier installers could leave .env owned by root
sudo chown "$(id -u):$(id -g)" .env

mkdir -p -m 700 ../sirius-backup
cp -p .env ../sirius-backup/env
cp -Rp secrets ../sirius-backup/secrets
docker exec sirius-postgres sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > ../sirius-backup/sirius.sql
```

### 2. Get the new files

```bash
git fetch --tags
git checkout v1.3.1
```

### 3. Check your agent TLS files

Skip this step if you have no remote agents that verify the Sirius certificate. The installer will create a new pair.

If you already have a certificate that your agents trust, keep using it. Add its location to `.env` before you run the installer. For the old default location, that is:

```bash
cat >> .env <<EOT
GRPC_TLS_CERT_HOST_PATH=$HOME/.local/state/sirius/grpc-server.crt
GRPC_TLS_KEY_HOST_PATH=$HOME/.local/state/sirius/grpc-server.key
EOT
```

If `.env` already names both files, you have nothing to do. A key that v1.3.0 or v1.2.10 could read stays readable.

### 4. Run the installer

```bash
docker compose -f docker-compose.installer.yaml run --rm sirius-installer --non-interactive --no-print-secrets
```

The installer keeps your passwords, keys, URLs and TLS paths. It adds the RabbitMQ login and changes `RABBITMQ_URL` only if it points to the bundled broker. A URL for a broker of your own stays as it is. If `IMAGE_TAG` in `.env` names a release older than v1.3.1, the installer clears it, because these Compose files need newer images. To pin this release, set `IMAGE_TAG=v1.3.1` afterwards.

### 5. Download the images and stop the application

```bash
docker compose pull
docker compose stop sirius-ui sirius-api sirius-engine
```

### 6. Keep a password that you changed in Sirius

Do this if you changed the password or the user name on the settings page. Up to v1.3.0 the login database is stored inside the `sirius-ui` container, and step 7 replaces that container. Copy the database into the new volume first:

```bash
docker cp sirius-ui:/app/prisma/dev.db ./sirius-ui-login.db
chmod 600 ./sirius-ui-login.db
docker compose run --rm --no-deps -T --user root --entrypoint sh sirius-ui \
  -c 'cat > /app/prisma-data/dev.db && chown 1001:1001 /app/prisma-data/dev.db && chmod 600 /app/prisma-data/dev.db' \
  < ./sirius-ui-login.db
```

If you skip this step, Sirius creates a new login: user `admin` with the `INITIAL_ADMIN_PASSWORD` from `.env`. A changed password or user name is then gone, and it cannot be recovered after step 7 unless you still have `sirius-ui-login.db`. Scan data is not affected.

From v1.3.1 on, the login is kept when containers are replaced.

### 7. Start v1.3.1

```bash
docker compose up -d
docker compose ps
```

All six services should become healthy within a few minutes. `sirius-migrate` exits with status 0. Sign in, check your hosts and findings, and then delete the copy of the login database:

```bash
rm -f ./sirius-ui-login.db
```

## Check the result

```bash
# Lists "sirius" and no "guest"
docker compose exec sirius-rabbitmq rabbitmqctl -q list_users

# Shows 127.0.0.1 in front of 5432, 6379, 5672 and 15672
docker compose ps --format 'table {{.Name}}\t{{.Ports}}'
```

If `sirius-rabbitmq` stays unhealthy, run `docker compose logs sirius-rabbitmq`. The lines that start with `[sirius-rabbitmq]` say what is wrong. Correct `.env`, or run the installer again, and then run `docker compose up -d`.

If `sirius-engine` restarts and reports that an agent TLS file is not readable, run `sudo chgrp 1001` and `sudo chmod 640` on the file it names.

## Expose infrastructure ports on purpose

If another machine needs PostgreSQL, Valkey or RabbitMQ, set the address of one network interface in `.env`:

```dotenv
SIRIUS_INFRA_BIND_ADDR=192.0.2.10
```

Then run `docker compose up -d`. A plain `docker compose restart` does not apply it.

This applies to all four ports. Valkey has no password, so allow only the machines that need access in your firewall. Ports published by Docker can bypass host firewalls such as `ufw`. To open a single port only, leave the setting as it is and add a `docker-compose.override.yaml`:

```yaml
services:
  sirius-postgres:
    ports:
      - "192.0.2.10:5432:5432"
```

An SSH tunnel often makes this unnecessary: `ssh -L 5432:127.0.0.1:5432 sirius-host`.

Tools of your own that used `guest` need the new login. You find it in `.env` as `RABBITMQ_DEFAULT_USER` and `RABBITMQ_DEFAULT_PASS`.

## Change passwords later

```bash
docker compose -f docker-compose.installer.yaml run --rm sirius-installer --force
docker compose up -d --force-recreate
```

PostgreSQL and RabbitMQ apply their new passwords to the existing data when they start. `--force` renews a certificate that the installer created, and never replaces one that you supplied. Agents that trust the installer's certificate need the new one.

`--force` also writes a new `INITIAL_ADMIN_PASSWORD`, but that value is only used when the login is first created. It does not change the password of an existing account. If you lost that password, reset it to the value in `.env`:

```bash
docker compose exec -e FORCE_RESET_ADMIN_PASSWORD=1 sirius-ui npx prisma db seed
```

## New images with an older Compose file

If `IMAGE_TAG` is not set, `docker compose pull` can bring v1.3.1 images to an installation that still has the files of v1.2.10 or v1.3.0. The new images start with those files. In that case nothing in the table above changes for RabbitMQ and the ports: `guest` keeps working and all ports stay open to the network. Follow the upgrade steps to get the new defaults.

The older files also keep the login database inside the `sirius-ui` container. As with every earlier update, replacing that container resets a changed user name or password. To keep it, follow the upgrade steps instead, including step 6.

## Go back to v1.3.0

The database schema is the same in both releases, so your data can stay in place.

```bash
# Save scan templates and other cached data in the format v1.3.0 reads
docker compose exec sirius-valkey valkey-cli config set appendonly no
docker compose exec sirius-valkey rm -rf /data/appendonlydir

docker compose down
git checkout v1.3.0

# v1.3.0 containers use other user IDs. ./secrets itself stays closed to other users.
# Leave out grpc-server.key if you use your own TLS files.
chmod 644 secrets/sirius_api_key.txt secrets/grpc-server.key
```

Set `IMAGE_TAG=v1.3.0` in `.env`, and then start Sirius:

```bash
docker compose pull
docker compose up -d
```

Keep the `.env` that the v1.3.1 installer wrote. RabbitMQ no longer has a `guest` user, and v1.3.0 reads the new login from `RABBITMQ_URL`. If you changed your own TLS key, make sure that UID 999 can read it.

After going back, the four infrastructure ports are open to the network again, and you sign in as `admin` with the `INITIAL_ADMIN_PASSWORD` from `.env`.
