-- Optional. Only where the TimescaleDB extension is installed. Run after 001_schema.sql, before loading prices.
CREATE EXTENSION IF NOT EXISTS timescaledb;
SELECT create_hypertable('market.price_daily', 'day', chunk_time_interval => interval '1 year', migrate_data => true);
ALTER TABLE market.price_daily SET (timescaledb.compress, timescaledb.compress_segmentby = 'instrument_id', timescaledb.compress_orderby = 'day');
SELECT add_compression_policy('market.price_daily', interval '2 years');
