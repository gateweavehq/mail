-- Reset links asked for before their identifiers were hashed cannot be carried over: SQLite cannot
-- hash them in place. Ending them is safe because whoever holds one asks for another.
DELETE FROM verification WHERE identifier LIKE 'reset-password:%';
