"""
Week 5 Lab — Batch ETL: MariaDB OLTP -> PostgreSQL DWH ddd

Source tables:
  maria_db.accounts
  maria_db.customers
  maria_db.transactions

Target tables (created by 02_postgresql_dwh.sql):
  dwh.dim_account
  dwh.dim_transaction_type
  dwh.dim_date
  dwh.fact_transaction
  audit.etl_batch_log

The script also creates audit.etl_watermark to track incremental progress.

Install:
  py -m pip install -r requirements-etl.txt

PowerShell example:
  $env:MARIA_DB_HOST = "127.0.0.1"
  $env:MARIA_DB_PORT = "3307"
  $env:MARIA_DB_NAME = "maria_db"
  $env:MARIA_DB_USER = "etl_user"
  $env:MARIA_DB_PASSWORD = "elt_pass!#$%"

  $env:PG_HOST = "127.0.0.1"
  $env:PG_PORT = "5432"
  $env:PG_DATABASE = "bank_db"       # Change to your PostgreSQL database
  $env:PG_USER = "etl_user"
  $env:PG_PASSWORD = "elt_pass!#$%"

Run:
  py .\\week5_batch_etl.py

Optional:
  $env:ETL_BATCH_SIZE = "5000"
  py .\\week5_batch_etl.py

This is an incremental batch load. It loads new/changed source transactions,
upserts dimensions and facts, and records each run in audit.etl_batch_log.
Use synthetic lab data only.
"""

import os
import sys
import uuid
from datetime import date, datetime
from decimal import Decimal

import pymysql
import psycopg2
from psycopg2.extras import execute_values


# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

MARIA_CONFIG = {
    "host": os.getenv("MARIA_DB_HOST", "127.0.0.1"),
    "port": int(os.getenv("MARIA_DB_PORT", "3307")),
    "database": os.getenv("MARIA_DB_NAME", "maria_db"),
    "user": os.getenv("MARIA_DB_USER", "etl_user"),
    "password": os.getenv("MARIA_DB_PASSWORD", "elt_pass!#$%"),
    "connect_timeout": 10,
    "charset": "utf8mb4",
}

PG_CONFIG = {
    "host": os.getenv("PG_HOST", "127.0.0.1"),
    "port": int(os.getenv("PG_PORT", "5432")),
    "dbname": os.getenv("PG_DATABASE", "bank_db"),
    "user": os.getenv("PG_USER", "etl_user"),
    "password": os.getenv("PG_PASSWORD", "elt_pass!#$%"),
    "connect_timeout": 10,
}

BATCH_SIZE = int(os.getenv("ETL_BATCH_SIZE", "5000"))
PIPELINE_NAME = "mariadb_to_postgresql_banking_batch"
SOURCE_NAME = "MariaDB.maria"


# ---------------------------------------------------------------------------
# Connections and setup
# ---------------------------------------------------------------------------

def connect_mariadb():
    if not MARIA_CONFIG["password"]:
        raise RuntimeError("Set MARIA_DB_PASSWORD before running the ETL.")
    return pymysql.connect(**MARIA_CONFIG)


def connect_postgres():
    if not PG_CONFIG["password"]:
        raise RuntimeError("Set PG_PASSWORD before running the ETL.")
    return psycopg2.connect(**PG_CONFIG)


def ensure_etl_metadata(pg_conn):
    """Create the incremental watermark table if it does not exist."""
    with pg_conn.cursor() as cur:
        cur.execute("CREATE SCHEMA IF NOT EXISTS audit")
        cur.execute("""
            CREATE TABLE IF NOT EXISTS audit.etl_watermark (
                pipeline_name VARCHAR(100) PRIMARY KEY,
                last_updated_at TIMESTAMP NOT NULL,
                last_transaction_id BIGINT NOT NULL DEFAULT 0,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
        """)
        cur.execute("""
            INSERT INTO audit.etl_watermark
                (pipeline_name, last_updated_at, last_transaction_id)
            VALUES (%s, %s, %s)
            ON CONFLICT (pipeline_name) DO NOTHING
        """, (PIPELINE_NAME, datetime(1970, 1, 1), 0))
    pg_conn.commit()


def create_batch_log(pg_conn, batch_id):
    with pg_conn.cursor() as cur:
        cur.execute("""
            INSERT INTO audit.etl_batch_log
                (batch_id, pipeline_name, source_name, status)
            VALUES (%s, %s, %s, 'RUNNING')
        """, (batch_id, PIPELINE_NAME, SOURCE_NAME))
    pg_conn.commit()


# ---------------------------------------------------------------------------
# Extract
# ---------------------------------------------------------------------------

def get_watermark(pg_conn):
    with pg_conn.cursor() as cur:
        cur.execute("""
            SELECT last_updated_at, last_transaction_id
            FROM audit.etl_watermark
            WHERE pipeline_name = %s
        """, (PIPELINE_NAME,))
        row = cur.fetchone()

    if not row:
        return datetime(1970, 1, 1), 0
    return row[0], row[1]


def extract_accounts(maria_conn):
    """Extract account attributes together with their customer key."""
    sql = """
        SELECT
            a.account_id,
            a.customer_id,
            a.account_number,
            a.account_type,
            a.currency,
            a.account_status
        FROM accounts a
        INNER JOIN customers c
            ON c.customer_id = a.customer_id
        ORDER BY a.account_id
    """
    with maria_conn.cursor() as cur:
        cur.execute(sql)
        return cur.fetchall()


def extract_transactions(maria_conn, watermark_ts, watermark_id):
    """
    Extract one ordered batch after the composite watermark.

    The transaction_id tie-breaker prevents rows sharing the same updated_at
    timestamp from being skipped when a batch-size limit is reached.
    """
    sql = """
        SELECT
            transaction_id,
            account_id,
            transaction_type,
            transaction_ts,
            amount,
            currency,
            transaction_status,
            counterparty_account_id,
            description,
            updated_at
        FROM transactions
        WHERE
            updated_at > %s
            OR (updated_at = %s AND transaction_id > %s)
        ORDER BY updated_at, transaction_id
        LIMIT %s
    """
    with maria_conn.cursor() as cur:
        cur.execute(sql, (watermark_ts, watermark_ts, watermark_id, BATCH_SIZE))
        return cur.fetchall()


# ---------------------------------------------------------------------------
# Transform and load dimensions
# ---------------------------------------------------------------------------

def load_dim_account(pg_conn, account_rows):
    if not account_rows:
        return

    values = [
        (
            row[0],  # source_account_id
            row[1],  # source_customer_id
            row[2],  # account_number
            row[3],  # account_type
            row[4],  # currency
            row[5],  # account_status
        )
        for row in account_rows
    ]

    sql = """
        INSERT INTO dwh.dim_account
            (source_account_id, source_customer_id, account_number,
             account_type, currency, account_status)
        VALUES %s
        ON CONFLICT (source_account_id) DO UPDATE SET
            source_customer_id = EXCLUDED.source_customer_id,
            account_number = EXCLUDED.account_number,
            account_type = EXCLUDED.account_type,
            currency = EXCLUDED.currency,
            account_status = EXCLUDED.account_status
    """
    with pg_conn.cursor() as cur:
        execute_values(cur, sql, values, page_size=1000)


def load_dim_transaction_types(pg_conn, transaction_rows):
    transaction_types = sorted({row[2] for row in transaction_rows if row[2]})
    if not transaction_types:
        return

    values = [(value,) for value in transaction_types]
    sql = """
        INSERT INTO dwh.dim_transaction_type (transaction_type)
        VALUES %s
        ON CONFLICT (transaction_type) DO NOTHING
    """
    with pg_conn.cursor() as cur:
        execute_values(cur, sql, values)


def load_dim_dates(pg_conn, transaction_rows):
    dates = sorted({row[3].date() for row in transaction_rows})
    if not dates:
        return

    values = []
    for transaction_date in dates:
        values.append((
            int(transaction_date.strftime("%Y%m%d")),
            transaction_date,
            transaction_date.day,
            transaction_date.month,
            transaction_date.strftime("%B"),
            (transaction_date.month - 1) // 3 + 1,
            transaction_date.year,
            transaction_date.isoweekday(),
        ))

    sql = """
        INSERT INTO dwh.dim_date
            (date_key, full_date, day_of_month, month_number, month_name,
             quarter_number, year_number, day_of_week)
        VALUES %s
        ON CONFLICT (date_key) DO NOTHING
    """
    with pg_conn.cursor() as cur:
        execute_values(cur, sql, values)


def get_dimension_key_maps(pg_conn, transaction_rows):
    account_ids = sorted({row[1] for row in transaction_rows})
    type_names = sorted({row[2] for row in transaction_rows})

    with pg_conn.cursor() as cur:
        cur.execute("""
            SELECT source_account_id, account_key
            FROM dwh.dim_account
            WHERE source_account_id = ANY(%s)
        """, (account_ids,))
        account_map = dict(cur.fetchall())

        cur.execute("""
            SELECT transaction_type, transaction_type_key
            FROM dwh.dim_transaction_type
            WHERE transaction_type = ANY(%s)
        """, (type_names,))
        type_map = dict(cur.fetchall())

    return account_map, type_map


# ---------------------------------------------------------------------------
# Transform and load fact table
# ---------------------------------------------------------------------------

def load_fact_transactions(pg_conn, transaction_rows, batch_id):
    if not transaction_rows:
        return 0

    account_map, type_map = get_dimension_key_maps(pg_conn, transaction_rows)

    fact_values = []
    missing_accounts = []
    missing_types = []

    for row in transaction_rows:
        (
            source_transaction_id,
            source_account_id,
            transaction_type,
            transaction_ts,
            amount,
            currency,
            transaction_status,
            counterparty_account_id,
            description,
            source_updated_at,
        ) = row

        account_key = account_map.get(source_account_id)
        transaction_type_key = type_map.get(transaction_type)

        if account_key is None:
            missing_accounts.append((source_transaction_id, source_account_id))
            continue
        if transaction_type_key is None:
            missing_types.append((source_transaction_id, transaction_type))
            continue
        if amount is None or Decimal(amount) < 0:
            raise ValueError(
                f"Invalid amount for source transaction {source_transaction_id}: {amount}"
            )

        date_key = int(transaction_ts.date().strftime("%Y%m%d"))

        fact_values.append((
            source_transaction_id,
            account_key,
            transaction_type_key,
            date_key,
            transaction_ts,
            amount,
            currency,
            transaction_status,
            counterparty_account_id,
            description,
            source_updated_at,
            batch_id,
        ))

    if missing_accounts or missing_types:
        details = []
        if missing_accounts:
            details.append(f"missing account dimension keys: {missing_accounts[:10]}")
        if missing_types:
            details.append(f"missing transaction type keys: {missing_types[:10]}")
        raise ValueError("; ".join(details))

    sql = """
        INSERT INTO dwh.fact_transaction
            (source_transaction_id, account_key, transaction_type_key,
             transaction_date_key, transaction_ts, amount, currency,
             transaction_status, counterparty_account_id, description,
             source_updated_at, etl_batch_id)
        VALUES %s
        ON CONFLICT (source_transaction_id) DO UPDATE SET
            account_key = EXCLUDED.account_key,
            transaction_type_key = EXCLUDED.transaction_type_key,
            transaction_date_key = EXCLUDED.transaction_date_key,
            transaction_ts = EXCLUDED.transaction_ts,
            amount = EXCLUDED.amount,
            currency = EXCLUDED.currency,
            transaction_status = EXCLUDED.transaction_status,
            counterparty_account_id = EXCLUDED.counterparty_account_id,
            description = EXCLUDED.description,
            source_updated_at = EXCLUDED.source_updated_at,
            etl_batch_id = EXCLUDED.etl_batch_id,
            dw_loaded_at = CURRENT_TIMESTAMP
    """
    with pg_conn.cursor() as cur:
        execute_values(cur, sql, fact_values, page_size=1000)

    return len(fact_values)


# ---------------------------------------------------------------------------
# Batch orchestration
# ---------------------------------------------------------------------------

def update_watermark(pg_conn, last_row):
    if not last_row:
        return

    last_updated_at = last_row[9]
    last_transaction_id = last_row[0]

    with pg_conn.cursor() as cur:
        cur.execute("""
            UPDATE audit.etl_watermark
            SET last_updated_at = %s,
                last_transaction_id = %s,
                updated_at = CURRENT_TIMESTAMP
            WHERE pipeline_name = %s
        """, (last_updated_at, last_transaction_id, PIPELINE_NAME))


def mark_batch_success(pg_conn, batch_id, extracted_count, loaded_count):
    with pg_conn.cursor() as cur:
        cur.execute("""
            UPDATE audit.etl_batch_log
            SET finished_at = CURRENT_TIMESTAMP,
                status = 'SUCCESS',
                extracted_count = %s,
                accepted_count = %s,
                rejected_count = 0,
                loaded_count = %s
            WHERE batch_id = %s
        """, (extracted_count, loaded_count, loaded_count, batch_id))


def mark_batch_failed(pg_conn, batch_id, error_message, extracted_count=0):
    # This is called after rolling back the data transaction.
    try:
        pg_conn.rollback()
        with pg_conn.cursor() as cur:
            cur.execute("""
                UPDATE audit.etl_batch_log
                SET finished_at = CURRENT_TIMESTAMP,
                    status = 'FAILED',
                    extracted_count = %s,
                    error_message = %s
                WHERE batch_id = %s
            """, (extracted_count, str(error_message)[:8000], batch_id))
        pg_conn.commit()
    except Exception:
        pg_conn.rollback()
        print("WARNING: Could not update the ETL batch log to FAILED.")


def run_batch():
    batch_id = str(uuid.uuid4())
    maria_conn = None
    pg_conn = None
    extracted_count = 0

    print("=" * 72)
    print(f"Starting batch ETL: {batch_id}")

    try:
        maria_conn = connect_mariadb()
        pg_conn = connect_postgres()

        ensure_etl_metadata(pg_conn)
        create_batch_log(pg_conn, batch_id)

        watermark_ts, watermark_id = get_watermark(pg_conn)
        print(f"Watermark: {watermark_ts} / transaction_id={watermark_id}")

        # Extract source data.
        account_rows = extract_accounts(maria_conn)
        transaction_rows = extract_transactions(
            maria_conn, watermark_ts, watermark_id
        )
        extracted_count = len(transaction_rows)

        print(f"Extracted accounts: {len(account_rows)}")
        print(f"Extracted transactions: {extracted_count}")

        # All target changes below are committed together.
        load_dim_account(pg_conn, account_rows)
        load_dim_transaction_types(pg_conn, transaction_rows)
        load_dim_dates(pg_conn, transaction_rows)

        loaded_count = load_fact_transactions(
            pg_conn, transaction_rows, batch_id
        )

        update_watermark(pg_conn, transaction_rows[-1] if transaction_rows else None)
        mark_batch_success(
            pg_conn, batch_id, extracted_count, loaded_count
        )
        pg_conn.commit()

        print("Batch completed successfully.")
        print(f"Extracted transactions : {extracted_count}")
        print(f"Loaded/upserted facts  : {loaded_count}")
        print(f"Batch ID               : {batch_id}")

    except Exception as exc:
        if pg_conn is not None:
            mark_batch_failed(pg_conn, batch_id, exc, extracted_count)
        print(f"ETL FAILED: {exc}", file=sys.stderr)
        raise

    finally:
        if maria_conn is not None:
            maria_conn.close()
        if pg_conn is not None:
            pg_conn.close()

    print("=" * 72)


if __name__ == "__main__":
    if BATCH_SIZE < 1:
        raise SystemExit("ETL_BATCH_SIZE must be greater than zero.")
    run_batch()
