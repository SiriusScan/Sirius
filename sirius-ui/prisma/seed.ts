import { PrismaClient } from '@prisma/client';
import { hash } from 'bcrypt';
const prisma = new PrismaClient();

async function main() {
  const forceReset = process.env.FORCE_RESET_ADMIN_PASSWORD === '1';

  try {
    // Check for an existing admin account (by username or default seed email,
    // in case the operator renamed the admin account display/sign-in name).
    const existingUser = await prisma.user.findFirst({
      where: {
        OR: [{ name: 'admin' }, { email: 'admin@example.com' }],
      },
    });

    if (existingUser && !forceReset) {
      console.log(
        'Admin user already exists; preserving existing password:',
        existingUser.name,
      );
      return;
    }

    const rawPassword = process.env.INITIAL_ADMIN_PASSWORD;
    if (!rawPassword) {
      throw new Error('INITIAL_ADMIN_PASSWORD is required for database seed');
    }

    // Hash the password with bcrypt
    const hashedPassword = await hash(rawPassword, 10);

    if (existingUser) {
      // Only reset password when explicitly requested via FORCE_RESET_ADMIN_PASSWORD=1
      const updatedUser = await prisma.user.update({
        where: { id: existingUser.id },
        data: { password: hashedPassword },
      });
      console.log('Admin user password reset:', updatedUser.name);
    } else {
      // Create initial admin account
      const newUser = await prisma.user.create({
        data: {
          name: 'admin',
          email: 'admin@example.com',
          password: hashedPassword,
        },
      });
      console.log('New admin user created:', newUser.name);
    }
  } catch (error) {
    console.error('Error seeding admin user:', error);
    throw error;
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });