-- CreateTable
CREATE TABLE "LocalAuthInstall" (
    "id" TEXT NOT NULL,
    "bootstrapKeyHash" TEXT,
    "bootstrapKeyCiphertext" TEXT,
    "initializedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LocalAuthInstall_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LocalOperator" (
    "id" UUID NOT NULL,
    "username" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "displayName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LocalOperator_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LocalOperator_username_key" ON "LocalOperator"("username");
