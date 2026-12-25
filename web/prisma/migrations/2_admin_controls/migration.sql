-- CreateTable
CREATE TABLE "RateLimitSetting" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "limit" INTEGER NOT NULL,
    "windowSeconds" INTEGER NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "PluginSetting" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "service" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "configJson" TEXT,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "PluginSetting_service_kind_name_key" ON "PluginSetting"("service", "kind", "name");
