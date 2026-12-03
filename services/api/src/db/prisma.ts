import { PrismaClient } from "@prisma/client";

const prismaClientSingleton = () => new PrismaClient();

const globalForPrisma = globalThis as typeof globalThis & {
  workspherePrisma?: ReturnType<typeof prismaClientSingleton>;
};

export const prisma =
  globalForPrisma.workspherePrisma ?? prismaClientSingleton();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.workspherePrisma = prisma;
}
