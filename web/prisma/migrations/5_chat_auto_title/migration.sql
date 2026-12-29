-- AlterTable
ALTER TABLE "Chat" ADD COLUMN "autoTitle" BOOLEAN NOT NULL DEFAULT true;

-- Existing chats with a title other than the default could have been renamed
-- by the user before this column existed; treat them as user-set so an edit
-- never silently overwrites a chosen title.
UPDATE "Chat" SET "autoTitle" = false WHERE "title" <> 'New chat';
