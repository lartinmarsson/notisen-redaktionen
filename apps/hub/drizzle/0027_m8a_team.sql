CREATE TABLE "approval_substitutes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"bot_id" uuid,
	"substitute_id" uuid NOT NULL,
	"from_day" text,
	"to_day" text,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "decided_by_name" text;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "decided_as_substitute" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "approval_substitutes" ADD CONSTRAINT "approval_substitutes_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_substitutes" ADD CONSTRAINT "approval_substitutes_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_substitutes" ADD CONSTRAINT "approval_substitutes_substitute_id_users_id_fk" FOREIGN KEY ("substitute_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_substitutes_owner_all_uq" ON "approval_substitutes" USING btree ("owner_id") WHERE "approval_substitutes"."bot_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_substitutes_owner_bot_uq" ON "approval_substitutes" USING btree ("owner_id","bot_id") WHERE "approval_substitutes"."bot_id" is not null;--> statement-breakpoint
CREATE INDEX "approval_substitutes_substitute_idx" ON "approval_substitutes" USING btree ("substitute_id");