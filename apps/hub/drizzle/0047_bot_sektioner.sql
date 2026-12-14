-- Sektioner: en persons egna rubriker i vänstermenyn för att sortera sina botar ("Redaktionen", "Finans").
-- Bara sortering; en borttagen sektion lämnar botarna kvar utan sektion.
CREATE TABLE "bot_sections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bot_sections" ADD CONSTRAINT "bot_sections_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "bot_sections_owner_name_uq" ON "bot_sections" USING btree ("owner_id", lower("name"));
--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "section_id" uuid;
--> statement-breakpoint
ALTER TABLE "bots" ADD CONSTRAINT "bots_section_id_bot_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."bot_sections"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "bots_section_idx" ON "bots" USING btree ("section_id");
