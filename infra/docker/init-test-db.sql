SELECT 'CREATE DATABASE worksphere_test'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'worksphere_test')\gexec
