-- Install only after the approved historical backfill (110300). Once recorded,
-- creator attribution stays immutable; remaining historical NULL values also
-- stay NULL. Assignment/reassignment updates use shipments, never this column.
CREATE FUNCTION "prevent_order_creator_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."created_by_user_id" IS DISTINCT FROM OLD."created_by_user_id" THEN
    RAISE EXCEPTION 'ORDER_CREATOR_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "orders_creator_immutable"
  BEFORE UPDATE OF "created_by_user_id" ON "orders"
  FOR EACH ROW EXECUTE FUNCTION "prevent_order_creator_change"();

-- Forward rollback: DROP TRIGGER "orders_creator_immutable" ON "orders";
-- then DROP FUNCTION "prevent_order_creator_change"(); after explicit review.
