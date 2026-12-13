CREATE TABLE "assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"network" text NOT NULL,
	"kind" text NOT NULL,
	"symbol" text NOT NULL,
	"decimals" integer NOT NULL,
	"udt_code_hash" "bytea",
	"udt_hash_type" text,
	"udt_args" "bytea",
	"active" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assets_network_check" CHECK ("assets"."network" in ('devnet','testnet')),
	CONSTRAINT "assets_kind_check" CHECK ("assets"."kind" in ('CKB','UDT')),
	CONSTRAINT "assets_decimals_check" CHECK ("assets"."decimals" between 0 and 18),
	CONSTRAINT "assets_kind_shape_check" CHECK ((
        ("assets"."kind" = 'CKB'
          and "assets"."udt_code_hash" is null
          and "assets"."udt_hash_type" is null
          and "assets"."udt_args" is null)
        or
        ("assets"."kind" = 'UDT'
          and octet_length("assets"."udt_code_hash") = 32
          and "assets"."udt_hash_type" in ('data','data1','data2','type')
          and "assets"."udt_args" is not null)
      ))
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organizer_user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"slug" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"venue" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"cover_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "events_slug_unique" UNIQUE("slug"),
	CONSTRAINT "events_status_check" CHECK ("events"."status" in ('DRAFT','PUBLISHED','CANCELLED','ENDED')),
	CONSTRAINT "events_time_range_check" CHECK ("events"."ends_at" > "events"."starts_at")
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"ticket_type_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"unit_price_units" bigint NOT NULL,
	"total_units" bigint NOT NULL,
	"status" text DEFAULT 'RESERVED' NOT NULL,
	"payment_hash" text,
	"invoice" text,
	"invoice_expires_at" timestamp with time zone,
	"reservation_expires_at" timestamp with time zone NOT NULL,
	"recipient_address" text NOT NULL,
	"recipient_lock_hash" "bytea" NOT NULL,
	"checkout_intent" jsonb NOT NULL,
	"checkout_signature" text NOT NULL,
	"checkout_nonce" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	CONSTRAINT "orders_payment_hash_unique" UNIQUE("payment_hash"),
	CONSTRAINT "orders_checkout_nonce_unique" UNIQUE("checkout_nonce"),
	CONSTRAINT "orders_id_asset_key" UNIQUE("id","asset_id"),
	CONSTRAINT "orders_quantity_one_check" CHECK ("orders"."quantity" = 1),
	CONSTRAINT "orders_unit_price_check" CHECK ("orders"."unit_price_units" > 0),
	CONSTRAINT "orders_total_check" CHECK ("orders"."total_units" = "orders"."quantity" * "orders"."unit_price_units"),
	CONSTRAINT "orders_status_check" CHECK ("orders"."status" in (
        'RESERVED','PAYMENT_PENDING','PAID','TICKET_ISSUED','ISSUANCE_FAILED',
        'PAID_UNFULFILLED','PAYMENT_FAILED','EXPIRED','CANCELLED'
      )),
	CONSTRAINT "orders_recipient_lock_hash_check" CHECK (octet_length("orders"."recipient_lock_hash") = 32)
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"provider" text DEFAULT 'fiber' NOT NULL,
	"payment_hash" text NOT NULL,
	"invoice" text NOT NULL,
	"asset_id" uuid NOT NULL,
	"amount_units" bigint NOT NULL,
	"currency" text DEFAULT 'Fibt' NOT NULL,
	"udt_code_hash" "bytea",
	"udt_hash_type" text,
	"udt_args" "bytea",
	"status" text DEFAULT 'OPEN' NOT NULL,
	"fee_units" bigint,
	"failure_reason" text,
	"raw_status" text,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "payments_payment_hash_unique" UNIQUE("payment_hash"),
	CONSTRAINT "payments_amount_check" CHECK ("payments"."amount_units" > 0),
	CONSTRAINT "payments_status_check" CHECK ("payments"."status" in ('OPEN','RECEIVED','PAID','EXPIRED','CANCELLED')),
	CONSTRAINT "payments_currency_check" CHECK ("payments"."currency" in ('Fibb','Fibt','Fibd')),
	CONSTRAINT "payments_udt_snapshot_shape_check" CHECK ((
        ("payments"."udt_code_hash" is null
          and "payments"."udt_hash_type" is null
          and "payments"."udt_args" is null)
        or
        (octet_length("payments"."udt_code_hash") = 32
          and "payments"."udt_hash_type" in ('data','data1','data2','type')
          and "payments"."udt_args" is not null)
      ))
);
--> statement-breakpoint
CREATE TABLE "ticket_script_deployments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"network" text NOT NULL,
	"label" text NOT NULL,
	"status" text NOT NULL,
	"code_hash" "bytea" NOT NULL,
	"hash_type" text NOT NULL,
	"dep_tx_hash" "bytea" NOT NULL,
	"dep_index" integer NOT NULL,
	"issuer_lock_hash" "bytea" NOT NULL,
	"activated_at" timestamp with time zone,
	"retired_at" timestamp with time zone,
	"approved_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_script_deployments_network_check" CHECK ("ticket_script_deployments"."network" in ('devnet','testnet')),
	CONSTRAINT "ticket_script_deployments_status_check" CHECK ("ticket_script_deployments"."status" in ('candidate','active','retired','rejected','revoked')),
	CONSTRAINT "ticket_script_deployments_hash_type_check" CHECK ("ticket_script_deployments"."hash_type" in ('data','data1','data2','type')),
	CONSTRAINT "ticket_script_deployments_code_hash_check" CHECK (octet_length("ticket_script_deployments"."code_hash") = 32),
	CONSTRAINT "ticket_script_deployments_dep_tx_check" CHECK (octet_length("ticket_script_deployments"."dep_tx_hash") = 32),
	CONSTRAINT "ticket_script_deployments_issuer_check" CHECK (octet_length("ticket_script_deployments"."issuer_lock_hash") = 32),
	CONSTRAINT "ticket_script_deployments_dep_index_check" CHECK ("ticket_script_deployments"."dep_index" >= 0),
	CONSTRAINT "ticket_script_deployments_active_check" CHECK ("ticket_script_deployments"."status" <> 'active' or "ticket_script_deployments"."activated_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "ticket_type_prices" (
	"ticket_type_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"unit_amount" bigint NOT NULL,
	CONSTRAINT "ticket_type_prices_ticket_type_id_asset_id_pk" PRIMARY KEY("ticket_type_id","asset_id"),
	CONSTRAINT "ticket_type_prices_amount_check" CHECK ("ticket_type_prices"."unit_amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "ticket_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"capacity" integer NOT NULL,
	"reserved" integer DEFAULT 0 NOT NULL,
	"sold" integer DEFAULT 0 NOT NULL,
	"sales_start_at" timestamp with time zone,
	"sales_end_at" timestamp with time zone,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_types_capacity_check" CHECK ("ticket_types"."capacity" >= 0),
	CONSTRAINT "ticket_types_reserved_check" CHECK ("ticket_types"."reserved" >= 0),
	CONSTRAINT "ticket_types_sold_check" CHECK ("ticket_types"."sold" >= 0),
	CONSTRAINT "ticket_types_inventory_check" CHECK ("ticket_types"."reserved" + "ticket_types"."sold" <= "ticket_types"."capacity"),
	CONSTRAINT "ticket_types_status_check" CHECK ("ticket_types"."status" in ('ACTIVE','PAUSED','SOLD_OUT'))
);
--> statement-breakpoint
CREATE TABLE "tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"ticket_type_id" uuid NOT NULL,
	"deployment_id" uuid,
	"serial" integer DEFAULT 1 NOT NULL,
	"ticket_uid" "bytea" NOT NULL,
	"status" text DEFAULT 'PENDING_ISSUANCE' NOT NULL,
	"recipient_address" text NOT NULL,
	"recipient_lock_hash" "bytea" NOT NULL,
	"type_code_hash" "bytea",
	"type_hash_type" text,
	"type_args" "bytea",
	"issuance_tx_hash" "bytea",
	"ckb_outpoint_tx_hash" "bytea",
	"ckb_outpoint_index" integer,
	"issued_at" timestamp with time zone,
	"checked_in_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancellation_reason" text,
	"replaced_by_ticket_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tickets_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "tickets_ticket_uid_unique" UNIQUE("ticket_uid"),
	CONSTRAINT "tickets_issuance_tx_hash_unique" UNIQUE("issuance_tx_hash"),
	CONSTRAINT "tickets_serial_check" CHECK ("tickets"."serial" = 1),
	CONSTRAINT "tickets_status_check" CHECK ("tickets"."status" in (
        'PENDING_ISSUANCE','SUBMITTING','ISSUED','ISSUANCE_FAILED',
        'CHECKED_IN','CANCELLED'
      )),
	CONSTRAINT "tickets_recipient_lock_hash_check" CHECK (octet_length("tickets"."recipient_lock_hash") = 32),
	CONSTRAINT "tickets_cancelled_at_check" CHECK ("tickets"."status" <> 'CANCELLED' or "tickets"."cancelled_at" is not null),
	CONSTRAINT "tickets_ckb_outpoint_check" CHECK (("tickets"."ckb_outpoint_tx_hash" is null) = ("tickets"."ckb_outpoint_index" is null))
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"primary_address" text NOT NULL,
	"primary_lock_hash" "bytea" NOT NULL,
	"display_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_primary_address_unique" UNIQUE("primary_address"),
	CONSTRAINT "users_primary_lock_hash_unique" UNIQUE("primary_lock_hash")
);
--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_organizer_user_id_users_id_fk" FOREIGN KEY ("organizer_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_ticket_type_id_ticket_types_id_fk" FOREIGN KEY ("ticket_type_id") REFERENCES "public"."ticket_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_asset_fk" FOREIGN KEY ("order_id","asset_id") REFERENCES "public"."orders"("id","asset_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_type_prices" ADD CONSTRAINT "ticket_type_prices_ticket_type_id_ticket_types_id_fk" FOREIGN KEY ("ticket_type_id") REFERENCES "public"."ticket_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_type_prices" ADD CONSTRAINT "ticket_type_prices_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_types" ADD CONSTRAINT "ticket_types_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_ticket_type_id_ticket_types_id_fk" FOREIGN KEY ("ticket_type_id") REFERENCES "public"."ticket_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_deployment_id_ticket_script_deployments_id_fk" FOREIGN KEY ("deployment_id") REFERENCES "public"."ticket_script_deployments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_replaced_by_ticket_id_tickets_id_fk" FOREIGN KEY ("replaced_by_ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "assets_network_symbol_key" ON "assets" USING btree ("network","symbol");--> statement-breakpoint
CREATE UNIQUE INDEX "one_ckb_asset_per_network" ON "assets" USING btree ("network") WHERE "assets"."kind" = 'CKB';--> statement-breakpoint
CREATE UNIQUE INDEX "one_asset_per_udt_script" ON "assets" USING btree ("network","udt_code_hash","udt_hash_type","udt_args") WHERE "assets"."kind" = 'UDT';--> statement-breakpoint
CREATE INDEX "events_status_starts_at_idx" ON "events" USING btree ("status","starts_at");--> statement-breakpoint
CREATE INDEX "events_organizer_idx" ON "events" USING btree ("organizer_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_user_idempotency_key" ON "orders" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_one_active_per_user_event" ON "orders" USING btree ("user_id","event_id") WHERE "orders"."status" in ('RESERVED','PAYMENT_PENDING','PAID','ISSUANCE_FAILED','PAID_UNFULFILLED');--> statement-breakpoint
CREATE INDEX "orders_status_reservation_idx" ON "orders" USING btree ("status","reservation_expires_at");--> statement-breakpoint
CREATE INDEX "orders_payment_hash_idx" ON "orders" USING btree ("payment_hash");--> statement-breakpoint
CREATE INDEX "orders_event_status_idx" ON "orders" USING btree ("event_id","status");--> statement-breakpoint
CREATE INDEX "orders_asset_status_idx" ON "orders" USING btree ("asset_id","status");--> statement-breakpoint
CREATE INDEX "payments_status_updated_idx" ON "payments" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "payments_asset_status_idx" ON "payments" USING btree ("asset_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_script_deployments_identity" ON "ticket_script_deployments" USING btree ("network","code_hash","hash_type");--> statement-breakpoint
CREATE UNIQUE INDEX "one_active_ticket_deployment" ON "ticket_script_deployments" USING btree ("network") WHERE "ticket_script_deployments"."status" = 'active';--> statement-breakpoint
CREATE INDEX "ticket_type_prices_asset_idx" ON "ticket_type_prices" USING btree ("asset_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_types_event_name_key" ON "ticket_types" USING btree ("event_id","name");--> statement-breakpoint
CREATE INDEX "ticket_types_event_idx" ON "ticket_types" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "tickets_recipient_lock_idx" ON "tickets" USING btree ("recipient_lock_hash");--> statement-breakpoint
CREATE INDEX "tickets_status_created_idx" ON "tickets" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "tickets_event_idx" ON "tickets" USING btree ("event_id");