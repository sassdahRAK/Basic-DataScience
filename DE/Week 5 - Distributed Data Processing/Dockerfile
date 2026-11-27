# Airflow 3.3.2 image with MariaDB and PostgreSQL client libraries for Week 5 ETL.
FROM apache/airflow:3.3.2

USER airflow

# These are the only additional Python libraries imported by week5_batch_etl.py.
# --no-deps avoids changing Airflow's preinstalled dependency set.
RUN pip install --no-cache-dir --no-deps \
    "PyMySQL>=1.1,<2.0" \
    "psycopg2-binary>=2.9,<3.0"
