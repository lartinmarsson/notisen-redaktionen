ALTER TABLE "models" ADD COLUMN "purpose" text DEFAULT 'chat' NOT NULL;--> statement-breakpoint
-- Models already added whose name says they make pictures (the same guess the hub makes for new models).
UPDATE "models" SET "purpose" = 'image' WHERE lower("name") ~ '(^|[-_./])image([-_.]|$)|(^|/)(dall-e|imagen|flux|stable-diffusion)';
