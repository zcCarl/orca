\set ON_ERROR_STOP on
\getenv api_password API_DB_PASSWORD
\getenv relay_password RELAY_DB_PASSWORD
\getenv push_password PUSH_DB_PASSWORD
CREATE ROLE orca_api LOGIN PASSWORD :'api_password';
CREATE ROLE orca_relay LOGIN PASSWORD :'relay_password';
CREATE ROLE orca_push LOGIN PASSWORD :'push_password';
CREATE DATABASE orca_api OWNER orca_api;
CREATE DATABASE orca_relay OWNER orca_relay;
CREATE DATABASE orca_push OWNER orca_push;
REVOKE ALL ON DATABASE orca_api FROM PUBLIC;
REVOKE ALL ON DATABASE orca_relay FROM PUBLIC;
REVOKE ALL ON DATABASE orca_push FROM PUBLIC;
REVOKE ALL ON DATABASE postgres FROM PUBLIC;
