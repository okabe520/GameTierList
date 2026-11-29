CREATE TABLE IF NOT EXISTS users (
    id uuid PRIMARY KEY,
    username text NOT NULL UNIQUE,
    nickname text NOT NULL,
    password_hash text,
    is_admin boolean NOT NULL DEFAULT false,
    is_public boolean NOT NULL DEFAULT false,
    disabled boolean NOT NULL DEFAULT false,
    session_version integer NOT NULL DEFAULT 1,
    activation_hash text,
    activation_expiry timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS boards (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    year smallint NOT NULL CHECK (year BETWEEN 1900 AND 2199),
    revision integer NOT NULL CHECK (revision >= 1),
    title text NOT NULL DEFAULT '',
    published boolean NOT NULL DEFAULT false,
    tiers jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, year)
);

CREATE TABLE IF NOT EXISTS board_receipts (
    user_id uuid NOT NULL,
    year smallint NOT NULL,
    change_id uuid NOT NULL,
    revision integer NOT NULL,
    PRIMARY KEY(user_id, year, change_id),
    FOREIGN KEY(user_id, year) REFERENCES boards(user_id, year) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS cover_assets (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    digest text NOT NULL,
    media_type text NOT NULL,
    content bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(user_id, digest)
);

CREATE TABLE IF NOT EXISTS board_assets (
    user_id uuid NOT NULL,
    year smallint NOT NULL,
    digest text NOT NULL,
    PRIMARY KEY(user_id, year, digest),
    FOREIGN KEY(user_id, year) REFERENCES boards(user_id, year) ON DELETE CASCADE,
    FOREIGN KEY(user_id, digest) REFERENCES cover_assets(user_id, digest)
);

CREATE TABLE IF NOT EXISTS throttle (
    bucket text NOT NULL,
    slot bigint NOT NULL,
    hits integer NOT NULL,
    PRIMARY KEY (bucket, slot)
);

CREATE TABLE IF NOT EXISTS settings (
    key text PRIMARY KEY,
    value jsonb NOT NULL
);
