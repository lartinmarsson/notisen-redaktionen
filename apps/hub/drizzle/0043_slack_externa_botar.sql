CREATE TABLE "slack_external_bots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" uuid NOT NULL,
	"slack_user_id" text NOT NULL,
	"slack_bot_id" text,
	"name" text NOT NULL,
	"allowed" boolean DEFAULT false NOT NULL,
	"added_by" uuid,
	"added_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "slack_external_bots" ADD CONSTRAINT "slack_external_bots_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_external_bots" ADD CONSTRAINT "slack_external_bots_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "slack_external_bots_uq" ON "slack_external_bots" USING btree ("bot_id","slack_user_id");
