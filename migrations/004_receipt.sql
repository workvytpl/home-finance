-- Optional receipt photo: file name inside the receipts folder (a Docker volume, not the database).
alter table transactions add column receipt_path text;
