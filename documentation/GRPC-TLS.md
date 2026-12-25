# Agent gRPC TLS configuration

The `sirius-engine` agent listener (`GRPC_AGENT_PORT`, default `50051`) runs with `GRPC_TRANSPORT=tls` and mounts its certificate and private key read-only as Docker Compose secrets at:

- `/run/secrets/grpc_server_cert` (`GRPC_TLS_CERT_FILE`)
- `/run/secrets/grpc_server_key` (`GRPC_TLS_KEY_FILE`)

`sirius-engine` runs as non-root **UID/GID `1001:1001`** (matching `sirius-api` and `sirius-ui`). Docker Compose file-backed secrets retain host ownership and permission bits, so the private key must be readable by UID/GID `1001` without being world-readable on production hosts.

## Out-of-the-box self-signed default

When you run the installer:

```bash
docker compose -f docker-compose.installer.yaml run --rm sirius-installer
```

`sirius-installer` automatically generates a self-signed X.509 v3 ECDSA P-256 certificate and PKCS#8 private key when they are absent and you have not pointed `GRPC_TLS_CERT_HOST_PATH` / `GRPC_TLS_KEY_HOST_PATH` to files of your own. `--force` renews a pair that the installer made, and keeps a certificate that you placed there yourself:

- Certificate: `./secrets/grpc-server.crt` (valid 825 days; SANs: `DNS:sirius-engine`, `DNS:engine`, `DNS:localhost`, `IP:127.0.0.1`, `IP:::1`; mode `0644`)
- Private key: `./secrets/grpc-server.key` (PKCS#8 PEM; mode `0640` owned `hostUID:1001` when run via `docker-compose.installer.yaml`)

`docker-compose.yaml` defaults `GRPC_TLS_CERT_HOST_PATH` and `GRPC_TLS_KEY_HOST_PATH` to `./secrets/grpc-server.crt` and `./secrets/grpc-server.key`, so `docker compose up -d` works out of the box. Both files are ignored by git via `secrets/.gitignore`.

> **Non-root installer runs:** If you invoke `sirius-installer` directly on the host as a non-root user whose primary GID is not `1001`, it writes `secrets/grpc-server.key` readable (`0644`) so Docker containers can open it and prints a reminder to restrict permissions with `sudo chown :1001 && chmod 640` on multi-user hosts.

> **Upgrading from v1.3.0 or earlier:** The default location was `$HOME/.local/state/sirius/`, and the engine ran as UID 999. See [step 3 of the upgrade guide](./UPGRADE-v1.3.1.md#3-check-your-agent-tls-files) to keep those files.

## Production setup with your own CA / certificate

For production deployments, issue a certificate from your organization's CA with Subject Alternative Names matching the DNS names or IP addresses that remote agents connect to, place the files outside version control, grant read access to UID/GID `1001` (never world-readable `0644`), and point `.env` to them.

### Option 1: Group ownership (`hostUID:1001`, mode `0640`)

```bash
sudo install -d -m 0750 -o "$(id -u)" -g 1001 /etc/sirius/tls
sudo install -m 0644 -o "$(id -u)" -g 1001 /path/to/fullchain.crt /etc/sirius/tls/grpc-server.crt
sudo install -m 0640 -o "$(id -u)" -g 1001 /path/to/server.key /etc/sirius/tls/grpc-server.key
```

### Option 2: POSIX ACLs (`setfacl`, keeping key `0600`)

```bash
sudo install -d -m 0750 /etc/sirius/tls
sudo install -m 0644 /path/to/fullchain.crt /etc/sirius/tls/grpc-server.crt
sudo install -m 0600 /path/to/server.key /etc/sirius/tls/grpc-server.key
sudo setfacl -m u:1001:rx /etc/sirius/tls
sudo setfacl -m u:1001:r /etc/sirius/tls/grpc-server.key
```

### Point Compose at the external files

Set these host paths (not container paths) in `.env`:

```dotenv
GRPC_TLS_CERT_HOST_PATH=/etc/sirius/tls/grpc-server.crt
GRPC_TLS_KEY_HOST_PATH=/etc/sirius/tls/grpc-server.key
```

The installer keeps both paths, also with `--force`, and does not generate `./secrets/grpc-server.{crt,key}`. It runs in a container that sees only the Sirius directory, so it cannot check files elsewhere. Restart `sirius-engine` to load rotated certificates:

```bash
docker compose up -d --force-recreate sirius-engine
```

## Renew the installer's certificate

The installer warns when the certificate has expired, expires within 60 days, or does not match its key. To renew only the certificate that the installer made:

```bash
rm secrets/grpc-server.crt secrets/grpc-server.key
docker compose -f docker-compose.installer.yaml run --rm sirius-installer --non-interactive --no-print-secrets
docker compose up -d --force-recreate sirius-engine
```

Then give the new `secrets/grpc-server.crt` to every agent that trusts the old one.

## Agent trust configuration and verification

- Configure each remote agent to trust the issuing CA (or the self-signed `./secrets/grpc-server.crt` for local testing) via `GRPC_TLS_CA_FILE`.
- Set `GRPC_TLS_SERVER_NAME` when the hostname agents dial differs from the certificate's DNS SAN.
- Distribute only the public CA / server certificate to agents—**never** distribute `grpc-server.key`.
- Verify the active listener from the host:

```bash
openssl s_client -connect 127.0.0.1:50051 \
  -servername sirius-engine \
  -verify_hostname sirius-engine \
  -verify_return_error \
  -CAfile "${GRPC_TLS_CERT_HOST_PATH:-./secrets/grpc-server.crt}" </dev/null
```

For Docker Swarm deployments (`docker-stack.swarm.yaml`), create external Swarm secrets named `grpc_server_cert` and `grpc_server_key` before deploying the stack. See the public `app-agent` gRPC TLS documentation for additional agent transport details.
