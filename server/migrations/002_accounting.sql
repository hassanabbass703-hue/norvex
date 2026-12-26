CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL DEFAULT nullif(current_setting('app.org', true), '')::uuid,
  company_id uuid NOT NULL REFERENCES companies,
  code text NOT NULL,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('asset','liability','equity','income','expense')),
  system_key text,
  is_cash boolean NOT NULL DEFAULT false CHECK (NOT is_cash OR type = 'asset'),
  UNIQUE (company_id, code),
  UNIQUE (company_id, id),
  UNIQUE (company_id, system_key)
);

CREATE TABLE accounting_periods (
  org_id uuid NOT NULL DEFAULT nullif(current_setting('app.org', true), '')::uuid,
  company_id uuid NOT NULL REFERENCES companies,
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  closed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (company_id, month)
);

CREATE TABLE journal_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL DEFAULT nullif(current_setting('app.org', true), '')::uuid,
  company_id uuid NOT NULL REFERENCES companies,
  number text NOT NULL,
  entry_date date NOT NULL,
  memo text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted')),
  source_type text NOT NULL,
  source_id uuid,
  reverses_id uuid REFERENCES journal_entries,
  created_by uuid NOT NULL,
  posted_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, id)
);
CREATE UNIQUE INDEX journal_source_once ON journal_entries (company_id, source_type, source_id) WHERE source_id IS NOT NULL;
CREATE UNIQUE INDEX journal_reversed_once ON journal_entries (reverses_id) WHERE reverses_id IS NOT NULL;
CREATE INDEX journal_date ON journal_entries (company_id, status, entry_date);

CREATE TABLE journal_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL DEFAULT nullif(current_setting('app.org', true), '')::uuid,
  company_id uuid NOT NULL,
  entry_id uuid NOT NULL,
  account_id uuid NOT NULL,
  debit numeric(18,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit numeric(18,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  CHECK ((debit = 0) <> (credit = 0)),
  FOREIGN KEY (company_id, entry_id) REFERENCES journal_entries (company_id, id),
  FOREIGN KEY (company_id, account_id) REFERENCES accounts (company_id, id)
);
CREATE INDEX journal_lines_entry ON journal_lines (entry_id);
CREATE INDEX journal_lines_account ON journal_lines (account_id);

CREATE TABLE bank_matches (
  org_id uuid NOT NULL DEFAULT nullif(current_setting('app.org', true), '')::uuid,
  company_id uuid NOT NULL REFERENCES companies,
  journal_line_id uuid PRIMARY KEY REFERENCES journal_lines,
  statement_ref text NOT NULL,
  matched_by uuid NOT NULL,
  matched_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION check_period() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'posted' AND EXISTS (SELECT 1 FROM accounting_periods p WHERE p.company_id = NEW.company_id
       AND p.month = date_trunc('month', NEW.entry_date)::date AND p.closed) THEN
    RAISE EXCEPTION 'Accounting period % is closed', to_char(NEW.entry_date, 'YYYY-MM') USING ERRCODE = 'NVX02';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_period BEFORE INSERT OR UPDATE ON journal_entries FOR EACH ROW EXECUTE FUNCTION check_period();

CREATE FUNCTION guard_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'posted' THEN RAISE EXCEPTION 'Posted journals are immutable' USING ERRCODE = 'NVX01'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_guard BEFORE UPDATE OR DELETE ON journal_entries FOR EACH ROW EXECUTE FUNCTION guard_entry();

-- Lines may only be written while the parent is still a draft.
CREATE FUNCTION guard_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND EXISTS (SELECT 1 FROM journal_entries WHERE id = OLD.entry_id AND status = 'posted') THEN
    RAISE EXCEPTION 'Posted journals are immutable' USING ERRCODE = 'NVX01';
  END IF;
  IF TG_OP <> 'DELETE' AND EXISTS (SELECT 1 FROM journal_entries WHERE id = NEW.entry_id AND status = 'posted') THEN
    RAISE EXCEPTION 'Posted journals are immutable' USING ERRCODE = 'NVX01';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_line_guard BEFORE INSERT OR UPDATE OR DELETE ON journal_lines FOR EACH ROW EXECUTE FUNCTION guard_line();

-- Checked at COMMIT: a posted journal must balance and be non-empty.
CREATE FUNCTION check_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d numeric; c numeric; n int;
BEGIN
  IF NEW.status = 'posted' THEN
    SELECT coalesce(sum(debit),0), coalesce(sum(credit),0), count(*) INTO d, c, n FROM journal_lines WHERE entry_id = NEW.id;
    IF n < 2 OR d <> c THEN
      RAISE EXCEPTION 'Journal % does not balance (debit %, credit %)', NEW.number, d, c USING ERRCODE = 'NVX03';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journal_balanced AFTER INSERT OR UPDATE ON journal_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_balanced();
