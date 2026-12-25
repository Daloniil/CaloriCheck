-- CaloriCheck Initial Schema (PostgreSQL 16 + JSONB + pg_trgm)

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. Users (Basic Auth: username + password hash)
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. User Profiles (Body metrics & calorie deficit parameters)
CREATE TABLE IF NOT EXISTS user_profiles (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    age INT NOT NULL DEFAULT 25 CHECK (age BETWEEN 10 AND 120),
    height_cm NUMERIC(5, 1) NOT NULL DEFAULT 175.0 CHECK (height_cm BETWEEN 80 AND 260),
    weight_kg NUMERIC(5, 1) NOT NULL DEFAULT 75.0 CHECK (weight_kg BETWEEN 25 AND 350),
    sex TEXT NOT NULL DEFAULT 'male' CHECK (sex IN ('male', 'female')),
    activity_level TEXT NOT NULL DEFAULT 'moderate'
        CHECK (activity_level IN ('sedentary', 'light', 'moderate', 'active', 'very_active')),
    goal_deficit_kcal INT NOT NULL DEFAULT 400 CHECK (goal_deficit_kcal BETWEEN -1500 AND 1500),
    timezone TEXT NOT NULL DEFAULT 'Europe/Kyiv',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Food Catalog Cache (NoSQL JSONB payload + trigram search for fast fuzzy lookup)
CREATE TABLE IF NOT EXISTS food_catalog_cache (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source TEXT NOT NULL CHECK (source IN ('openfoodfacts', 'usda', 'custom')),
    external_id TEXT NOT NULL,
    name TEXT NOT NULL,
    brand TEXT NOT NULL DEFAULT '',
    kcal_per_100g NUMERIC(7, 2) NOT NULL DEFAULT 0,
    protein_100g NUMERIC(6, 2) NOT NULL DEFAULT 0,
    fat_100g NUMERIC(6, 2) NOT NULL DEFAULT 0,
    carbs_100g NUMERIC(6, 2) NOT NULL DEFAULT 0,
    raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (source, external_id)
);

CREATE INDEX IF NOT EXISTS idx_food_catalog_name_trgm
    ON food_catalog_cache USING GIN (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_food_catalog_payload_gin
    ON food_catalog_cache USING GIN (raw_payload);

-- 4. Meal Entries (Food diary with flexible JSONB items array)
CREATE TABLE IF NOT EXISTS meal_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entry_date DATE NOT NULL,
    meal_type TEXT NOT NULL DEFAULT 'meal'
        CHECK (meal_type IN ('breakfast', 'lunch', 'dinner', 'snack', 'meal')),
    title TEXT NOT NULL DEFAULT '',
    total_kcal NUMERIC(8, 2) NOT NULL DEFAULT 0,
    protein_g NUMERIC(7, 2) NOT NULL DEFAULT 0,
    fat_g NUMERIC(7, 2) NOT NULL DEFAULT 0,
    carbs_g NUMERIC(7, 2) NOT NULL DEFAULT 0,
    items JSONB NOT NULL DEFAULT '[]'::jsonb,
    raw_transcript TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_meal_entries_user_date
    ON meal_entries (user_id, entry_date DESC);
CREATE INDEX IF NOT EXISTS idx_meal_entries_items_gin
    ON meal_entries USING GIN (items);

-- 5. Workout Entries (Separate category for workouts with JSONB metadata)
CREATE TABLE IF NOT EXISTS workout_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entry_date DATE NOT NULL,
    title TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'general',
    duration_min INT NOT NULL DEFAULT 30 CHECK (duration_min > 0),
    burned_kcal NUMERIC(8, 2) NOT NULL DEFAULT 0,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    raw_transcript TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_workout_entries_user_date
    ON workout_entries (user_id, entry_date DESC);
CREATE INDEX IF NOT EXISTS idx_workout_entries_meta_gin
    ON workout_entries USING GIN (metadata);
