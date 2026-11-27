/** Data Warehouse (DWH) **/

-- retrieve data
select  *
  from  public.dwh_sales;
 
-- clear data
delete
  from  public.dwh_sales;
  
-- delete table
 drop
table  public.dwh_sales;
 
 
 
/** Data Mart (DM) **/
-- retrieve data
select  * 
  from  public.datamart_sales;
 
-- aggregate data
select  sum(total_sale) total_sale
  from  public.datamart_sales;
  
-- clear data
delete
  from  public.datamart_sales;
  
-- delete table
 drop
table  public.datamart_sales;