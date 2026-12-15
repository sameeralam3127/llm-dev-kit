-- CreateTable
CREATE TABLE "RateLimitConfig" (
    "bucket" TEXT NOT NULL PRIMARY KEY,
    "limit" INTEGER NOT NULL,
    "windowSeconds" INTEGER NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

