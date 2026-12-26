-- Run once as a PostgreSQL superuser. CHANGE THE PASSWORDS for anything beyond a local machine.
CREATE ROLE novex_owner LOGIN PASSWORD 'novex_owner';
CREATE ROLE novex_app LOGIN PASSWORD 'novex_app';
CREATE DATABASE novex OWNER novex_owner;
CREATE DATABASE novex_test OWNER novex_owner;
