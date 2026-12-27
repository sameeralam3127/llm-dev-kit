-- CreateTable
CREATE TABLE "BrandingConfig" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'default',
    "appName" TEXT,
    "tagline" TEXT,
    "assistantName" TEXT,
    "logoUrl" TEXT,
    "logoData" TEXT,
    "logoMime" TEXT,
    "accentColor" TEXT,
    "updatedAt" DATETIME NOT NULL
);
