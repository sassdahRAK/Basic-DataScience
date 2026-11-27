-- WEEK 6 DATA WAREHOUSING LAB
-- PostgreSQL 17 | Retail Sales Data Warehouse | Synthetic teaching dataset
-- Run this script in a dedicated database (for example: week6_dwh_lab).
-- Re-running the script resets the lab schemas.

DROP SCHEMA IF EXISTS dwh CASCADE;
DROP SCHEMA IF EXISTS source_oltp CASCADE;

CREATE SCHEMA source_oltp;
CREATE SCHEMA dwh;

-- ============================================================
-- PART A. SIMULATED OPERATIONAL (OLTP) SOURCE
-- ============================================================

CREATE TABLE source_oltp.customers (
    customer_id       INTEGER PRIMARY KEY,
    customer_name     VARCHAR(100) NOT NULL,
    gender            VARCHAR(20),
    city              VARCHAR(60),
    customer_segment  VARCHAR(30)
);

CREATE TABLE source_oltp.products (
    product_id     INTEGER PRIMARY KEY,
    product_name   VARCHAR(100) NOT NULL,
    category       VARCHAR(60) NOT NULL,
    unit_cost      NUMERIC(10,2) NOT NULL CHECK (unit_cost >= 0)
);

CREATE TABLE source_oltp.stores (
    store_id       INTEGER PRIMARY KEY,
    store_name     VARCHAR(100) NOT NULL,
    city           VARCHAR(60) NOT NULL,
    region         VARCHAR(60) NOT NULL
);

CREATE TABLE source_oltp.orders (
    order_id       INTEGER PRIMARY KEY,
    customer_id    INTEGER NOT NULL REFERENCES source_oltp.customers(customer_id),
    store_id       INTEGER NOT NULL REFERENCES source_oltp.stores(store_id),
    order_date     DATE NOT NULL,
    order_status   VARCHAR(20) NOT NULL
);

CREATE TABLE source_oltp.order_items (
    order_item_id  INTEGER PRIMARY KEY,
    order_id       INTEGER NOT NULL REFERENCES source_oltp.orders(order_id),
    product_id     INTEGER NOT NULL REFERENCES source_oltp.products(product_id),
    quantity       INTEGER NOT NULL CHECK (quantity > 0),
    unit_price     NUMERIC(10,2) NOT NULL CHECK (unit_price >= 0),
    discount_pct   NUMERIC(5,2) NOT NULL DEFAULT 0
                   CHECK (discount_pct >= 0 AND discount_pct <= 100)
);

INSERT INTO source_oltp.customers VALUES
(1,'Sokha','Female','Phnom Penh','Regular'),
(2,'Dara','Male','Siem Reap','Premium'),
(3,'Malis','Female','Battambang','Regular'),
(4,'Vanna','Male','Phnom Penh','Premium'),
(5,'Bopha','Female','Kampong Cham','New'),
(6,'Rith','Male','Siem Reap','Regular');

INSERT INTO source_oltp.products VALUES
(101,'Laptop 14-inch','Electronics',520.00),
(102,'Wireless Mouse','Accessories',8.00),
(103,'Office Chair','Furniture',65.00),
(104,'USB-C Hub','Accessories',18.00),
(105,'Desk','Furniture',90.00);

INSERT INTO source_oltp.stores VALUES
(10,'Central Store','Phnom Penh','Central'),
(20,'Angkor Store','Siem Reap','North'),
(30,'Battambang Store','Battambang','West');

INSERT INTO source_oltp.orders VALUES
(1001,1,10,'2026-01-05','COMPLETED'),
(1002,2,20,'2026-01-08','COMPLETED'),
(1003,3,30,'2026-01-15','COMPLETED'),
(1004,1,10,'2026-02-02','COMPLETED'),
(1005,4,10,'2026-02-10','CANCELLED'),
(1006,5,30,'2026-02-18','COMPLETED'),
(1007,2,20,'2026-03-03','COMPLETED'),
(1008,6,20,'2026-03-12','COMPLETED'),
(1009,3,30,'2026-03-20','COMPLETED'),
(1010,4,10,'2026-03-25','COMPLETED');

INSERT INTO source_oltp.order_items VALUES
(1,1001,101,1,650.00,0),
(2,1001,102,2,12.00,0),
(3,1002,103,1,85.00,10),
(4,1002,104,2,25.00,0),
(5,1003,105,1,120.00,0),
(6,1003,102,3,12.00,5),
(7,1004,104,1,25.00,0),
(8,1004,103,2,85.00,0),
(9,1005,101,1,650.00,0),
(10,1006,105,2,120.00,10),
(11,1006,102,1,12.00,0),
(12,1007,101,1,650.00,5),
(13,1007,104,1,25.00,0),
(14,1008,103,1,85.00,0),
(15,1008,102,2,12.00,0),
(16,1009,105,1,120.00,0),
(17,1009,104,2,25.00,10),
(18,1010,101,1,650.00,0),
(19,1010,102,1,12.00,0);


-- ============================================================
-- PART A2. SOURCE DATA CHECK QUERIES (STUDENT QUESTIONS)
-- Run these after Part A has created and populated source_oltp.
-- ============================================================

-- A2.1 How many orders are in the source system?
SELECT COUNT(*) AS source_order_count
FROM source_oltp.orders;

-- A2.2 Which order is cancelled?
SELECT order_id, order_date, order_status
FROM source_oltp.orders
WHERE order_status = 'CANCELLED';

-- A2.3 Show source order lines and their order status.
-- Use this to understand why cancelled order lines are not loaded.
SELECT
    o.order_id,
    o.order_status,
    oi.order_item_id,
    oi.product_id,
    oi.quantity,
    oi.unit_price,
    oi.discount_pct
FROM source_oltp.orders o
JOIN source_oltp.order_items oi ON oi.order_id = o.order_id
ORDER BY o.order_id, oi.order_item_id;

-- ============================================================
-- PART B. DIMENSIONAL MODEL (STAR SCHEMA)
-- Grain of fact_sales: one row per order line of a COMPLETED order.
-- ============================================================

CREATE TABLE dwh.dim_date (
    date_key       INTEGER PRIMARY KEY, -- YYYYMMDD
    full_date      DATE NOT NULL UNIQUE,
    day_number     SMALLINT NOT NULL,
    month_number   SMALLINT NOT NULL,
    month_name     VARCHAR(15) NOT NULL,
    quarter_number SMALLINT NOT NULL,
    year_number    SMALLINT NOT NULL,
    day_of_week    VARCHAR(10) NOT NULL
);

CREATE TABLE dwh.dim_customer (
    customer_key      INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    customer_id       INTEGER NOT NULL UNIQUE, -- business/natural key
    customer_name     VARCHAR(100) NOT NULL,
    gender            VARCHAR(20),
    city              VARCHAR(60),
    customer_segment  VARCHAR(30)
);

CREATE TABLE dwh.dim_product (
    product_key    INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    product_id     INTEGER NOT NULL UNIQUE,
    product_name   VARCHAR(100) NOT NULL,
    category       VARCHAR(60) NOT NULL,
    unit_cost      NUMERIC(10,2) NOT NULL
);

CREATE TABLE dwh.dim_store (
    store_key    INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    store_id     INTEGER NOT NULL UNIQUE,
    store_name   VARCHAR(100) NOT NULL,
    city         VARCHAR(60) NOT NULL,
    region       VARCHAR(60) NOT NULL
);

CREATE TABLE dwh.fact_sales (
    sales_key       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id        INTEGER NOT NULL,
    order_item_id   INTEGER NOT NULL,
    date_key        INTEGER NOT NULL REFERENCES dwh.dim_date(date_key),
    customer_key    INTEGER NOT NULL REFERENCES dwh.dim_customer(customer_key),
    product_key     INTEGER NOT NULL REFERENCES dwh.dim_product(product_key),
    store_key       INTEGER NOT NULL REFERENCES dwh.dim_store(store_key),
    quantity        INTEGER NOT NULL CHECK (quantity > 0),
    unit_price      NUMERIC(10,2) NOT NULL,
    discount_pct    NUMERIC(5,2) NOT NULL,
    gross_sales     NUMERIC(12,2) NOT NULL,
    discount_amount NUMERIC(12,2) NOT NULL,
    net_sales       NUMERIC(12,2) NOT NULL,
    UNIQUE(order_id, order_item_id)
);

CREATE INDEX ix_fact_sales_date     ON dwh.fact_sales(date_key);
CREATE INDEX ix_fact_sales_customer ON dwh.fact_sales(customer_key);
CREATE INDEX ix_fact_sales_product  ON dwh.fact_sales(product_key);
CREATE INDEX ix_fact_sales_store    ON dwh.fact_sales(store_key);

-- ============================================================
-- PART C. ETL: EXTRACT, TRANSFORM, LOAD
-- ============================================================

-- C1. Load date dimension for the date range in the source.
INSERT INTO dwh.dim_date (
    date_key, full_date, day_number, month_number, month_name,
    quarter_number, year_number, day_of_week
)
SELECT
    TO_CHAR(d::date, 'YYYYMMDD')::INTEGER,
    d::date,
    EXTRACT(DAY FROM d)::SMALLINT,
    EXTRACT(MONTH FROM d)::SMALLINT,
    TO_CHAR(d::date, 'FMMonth'),
    EXTRACT(QUARTER FROM d)::SMALLINT,
    EXTRACT(YEAR FROM d)::SMALLINT,
    TO_CHAR(d::date, 'FMDay')
FROM generate_series(
    (SELECT MIN(order_date) FROM source_oltp.orders),
    (SELECT MAX(order_date) FROM source_oltp.orders),
    INTERVAL '1 day'
) AS gs(d);

-- C2. Load descriptive dimensions. Identity keys are generated by PostgreSQL.
INSERT INTO dwh.dim_customer (customer_id, customer_name, gender, city, customer_segment)
SELECT customer_id, customer_name, gender, city, customer_segment
FROM source_oltp.customers
ORDER BY customer_id;

INSERT INTO dwh.dim_product (product_id, product_name, category, unit_cost)
SELECT product_id, product_name, category, unit_cost
FROM source_oltp.products
ORDER BY product_id;

INSERT INTO dwh.dim_store (store_id, store_name, city, region)
SELECT store_id, store_name, city, region
FROM source_oltp.stores
ORDER BY store_id;

-- C3. Load the fact table. Exclude cancelled orders.
INSERT INTO dwh.fact_sales (
    order_id, order_item_id, date_key, customer_key, product_key, store_key,
    quantity, unit_price, discount_pct, gross_sales, discount_amount, net_sales
)
SELECT
    o.order_id,
    oi.order_item_id,
    TO_CHAR(o.order_date, 'YYYYMMDD')::INTEGER,
    dc.customer_key,
    dp.product_key,
    ds.store_key,
    oi.quantity,
    oi.unit_price,
    oi.discount_pct,
    ROUND(oi.quantity * oi.unit_price, 2),
    ROUND(oi.quantity * oi.unit_price * oi.discount_pct / 100.0, 2),
    ROUND(oi.quantity * oi.unit_price * (1 - oi.discount_pct / 100.0), 2)
FROM source_oltp.orders o
JOIN source_oltp.order_items oi ON oi.order_id = o.order_id
JOIN dwh.dim_customer dc ON dc.customer_id = o.customer_id
JOIN dwh.dim_product dp ON dp.product_id = oi.product_id
JOIN dwh.dim_store ds ON ds.store_id = o.store_id
WHERE o.order_status = 'COMPLETED';


-- A2.4 Confirm that only COMPLETED orders were loaded into the fact table.
SELECT
    o.order_status,
    COUNT(*) AS loaded_order_lines
FROM dwh.fact_sales fs
JOIN source_oltp.orders o ON o.order_id = fs.order_id
GROUP BY o.order_status
ORDER BY o.order_status;


-- A2.5 How many order lines does each source order contain?
-- This demonstrates why one order can create multiple fact rows.
SELECT order_id, COUNT(*) AS order_line_count
FROM source_oltp.order_items
GROUP BY order_id
ORDER BY order_id;

-- A2.6 Check whether any cancelled order appears in the fact table.
-- Expected result: zero rows.
SELECT fs.order_id, o.order_status
FROM dwh.fact_sales fs
JOIN source_oltp.orders o ON o.order_id = fs.order_id
WHERE o.order_status = 'CANCELLED';

-- ============================================================
-- PART D. VALIDATION
-- ============================================================

-- Expected: 6 customers, 5 products, 3 stores, 80 dates, 18 fact rows.
SELECT 'dim_customer' AS object_name, COUNT(*) AS row_count FROM dwh.dim_customer
UNION ALL SELECT 'dim_product', COUNT(*) FROM dwh.dim_product
UNION ALL SELECT 'dim_store', COUNT(*) FROM dwh.dim_store
UNION ALL SELECT 'dim_date', COUNT(*) FROM dwh.dim_date
UNION ALL SELECT 'fact_sales', COUNT(*) FROM dwh.fact_sales
ORDER BY object_name;

-- Expected totals: gross = 3,028.00; discount = 71.80; net = 2,956.20.
SELECT
    SUM(gross_sales) AS total_gross_sales,
    SUM(discount_amount) AS total_discount,
    SUM(net_sales) AS total_net_sales,
    SUM(quantity) AS units_sold
FROM dwh.fact_sales;

-- ============================================================
-- PART E. ANALYTICAL QUERIES
-- ============================================================

-- 1. Monthly sales trend
SELECT dd.year_number, dd.month_number, dd.month_name,
       ROUND(SUM(fs.net_sales), 2) AS net_sales
FROM dwh.fact_sales fs
JOIN dwh.dim_date dd ON dd.date_key = fs.date_key
GROUP BY dd.year_number, dd.month_number, dd.month_name
ORDER BY dd.year_number, dd.month_number;

-- 2. Sales by product category
SELECT dp.category,
       ROUND(SUM(fs.net_sales), 2) AS net_sales,
       SUM(fs.quantity) AS units_sold
FROM dwh.fact_sales fs
JOIN dwh.dim_product dp ON dp.product_key = fs.product_key
GROUP BY dp.category
ORDER BY net_sales DESC;

-- 3. Sales by store region
SELECT ds.region,
       ROUND(SUM(fs.net_sales), 2) AS net_sales
FROM dwh.fact_sales fs
JOIN dwh.dim_store ds ON ds.store_key = fs.store_key
GROUP BY ds.region
ORDER BY net_sales DESC;

-- 4. Top customers by net sales
SELECT dc.customer_name,
       ROUND(SUM(fs.net_sales), 2) AS net_sales
FROM dwh.fact_sales fs
JOIN dwh.dim_customer dc ON dc.customer_key = fs.customer_key
GROUP BY dc.customer_name
ORDER BY net_sales DESC
LIMIT 5;

-- 5. Average order value (aggregate line items to order first)
WITH order_totals AS (
    SELECT order_id, SUM(net_sales) AS order_net_sales
    FROM dwh.fact_sales
    GROUP BY order_id
)
SELECT ROUND(AVG(order_net_sales), 2) AS average_order_value
FROM order_totals;

-- 6. Revenue share by product category
WITH category_sales AS (
    SELECT dp.category, SUM(fs.net_sales) AS net_sales
    FROM dwh.fact_sales fs
    JOIN dwh.dim_product dp ON dp.product_key = fs.product_key
    GROUP BY dp.category
)
SELECT category,
       ROUND(net_sales, 2) AS net_sales,
       ROUND(100.0 * net_sales / SUM(net_sales) OVER (), 2) AS revenue_share_pct
FROM category_sales
ORDER BY net_sales DESC;

-- 7. Drill-down: year -> month -> day
SELECT dd.year_number, dd.month_number, dd.full_date,
       ROUND(SUM(fs.net_sales), 2) AS net_sales
FROM dwh.fact_sales fs
JOIN dwh.dim_date dd ON dd.date_key = fs.date_key
GROUP BY ROLLUP(dd.year_number, dd.month_number, dd.full_date)
ORDER BY dd.year_number NULLS LAST, dd.month_number NULLS LAST, dd.full_date NULLS LAST;

-- ============================================================
-- PART F. STUDENT CHALLENGES
-- ============================================================

-- Challenge 1: Find the top 3 products by net sales.
-- Challenge 2: Compare Premium vs Regular vs New customer segments.
-- Challenge 3: Which month had the highest sales?
-- Challenge 4: Calculate discount rate = total discount / total gross * 100.
-- Challenge 5: Add a new source order and demonstrate an incremental load.
--            (Discuss why production ETL needs a watermark/upsert strategy.)

-- Example answer: Challenge 1
SELECT dp.product_name, ROUND(SUM(fs.net_sales), 2) AS net_sales
FROM dwh.fact_sales fs
JOIN dwh.dim_product dp ON dp.product_key = fs.product_key
GROUP BY dp.product_name
ORDER BY net_sales DESC
LIMIT 3;

-- Example answer: Challenge 2
SELECT dc.customer_segment, ROUND(SUM(fs.net_sales), 2) AS net_sales
FROM dwh.fact_sales fs
JOIN dwh.dim_customer dc ON dc.customer_key = fs.customer_key
GROUP BY dc.customer_segment
ORDER BY net_sales DESC;

-- Example answer: Challenge 4
SELECT ROUND(100.0 * SUM(discount_amount) / NULLIF(SUM(gross_sales), 0), 2)
       AS discount_rate_pct
FROM dwh.fact_sales;
