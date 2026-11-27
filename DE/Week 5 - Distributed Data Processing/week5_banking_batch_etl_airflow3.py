"""
Week 5 — Airflow 3.3.2 DAG
Orchestrates incremental batch ETL from MariaDB OLTP to PostgreSQL DWH.

Expected mount:
  host ./include -> /opt/airflow/include
"""

from datetime import timedelta
import logging
import sys

import pendulum
from airflow.sdk import DAG
from airflow.providers.standard.operators.python import PythonOperator


ETL_MODULE_DIR = "/opt/airflow/include"


def run_banking_batch_etl():
    # Import inside the task process. The include directory must be mounted
    # into the container that actually executes tasks.
    if ETL_MODULE_DIR not in sys.path:
        sys.path.insert(0, ETL_MODULE_DIR)

    from week5_batch_etl import run_batch

    logging.info("Starting MariaDB-to-PostgreSQL banking batch ETL.")
    run_batch()
    logging.info("Banking batch ETL completed successfully.")


with DAG(
    dag_id="week5_banking_batch_etl",
    description="Incremental batch ETL from MariaDB OLTP to PostgreSQL 17 DWH",
    start_date=pendulum.datetime(2026, 11, 12, tz="Asia/Phnom_Penh"),
    schedule=timedelta(seconds=30),
    catchup=False,
    max_active_runs=1,
    max_active_tasks=1,
    default_args={
        "owner": "data-engineering",
        "depends_on_past": False,
        "retries": 2,
        "retry_delay": timedelta(seconds=30),
    },
    tags=["week5", "banking", "batch-etl"],
) as dag:

    execute_batch_etl = PythonOperator(
        task_id="execute_mariadb_to_postgresql_etl",
        python_callable=run_banking_batch_etl,
        execution_timeout=timedelta(minutes=10),
    )
