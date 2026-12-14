-- Självständighet: ett val per bot för hur ofta den frågar sin ägare (ask, independent, free).
-- Fri surfning går upp i valet: en bot som hade det på blir "independent", som betyder just det.
ALTER TABLE "bots" ADD COLUMN "autonomy" text DEFAULT 'ask' NOT NULL;
--> statement-breakpoint
UPDATE "bots" SET "autonomy" = 'independent', "free_browsing" = false WHERE "free_browsing";
