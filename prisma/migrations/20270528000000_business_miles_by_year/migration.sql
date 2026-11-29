-- Business miles kept per tax year (walk fault: a mileage entry made in January replaced the miles
-- of the year before, because a person had one miles slot, business_miles for business_miles_year).
-- One additive column: a JSON object { "<year>": miles } on tax_profiles, default '{}'. Existing
-- rows keep their miles as the year they were entered for: the backfill copies the old slot into
-- the object under its own year. The old two columns stay and are still written by the new code
-- too (the code running now reads only them, and a rollback must find the latest entry there). While
-- both versions run, the old slot is the one an old instance can change, so the new code reads it
-- first for the year it holds and the object for every other year. No DROP, no NOT NULL without a
-- default, safe for the code running now, which does not know the column.
ALTER TABLE "tax_profiles" ADD COLUMN "business_miles_by_year" JSONB NOT NULL DEFAULT '{}';

UPDATE "tax_profiles"
SET "business_miles_by_year" = jsonb_build_object("business_miles_year"::text, "business_miles")
WHERE "business_miles" IS NOT NULL AND "business_miles_year" IS NOT NULL;
