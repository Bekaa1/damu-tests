-- Remove the display label and its explanatory sentence from saved method texts.
UPDATE "test_versions"
SET "delivery" = replace(
      replace(("delivery" - 'keyPanelLabel')::text,
        'Протокол согласования ключа экспертной панелью проверяется отдельно. ', ''),
        'Сарапшылар тобының кілтті келісу хаттамасы бөлек тексеріледі. ', '')::jsonb,
    "limitations" = replace(
      replace("limitations"::text,
        'Протокол согласования ключа экспертной панелью проверяется отдельно. ', ''),
        'Сарапшылар тобының кілтті келісу хаттамасы бөлек тексеріледі. ', '')::jsonb
WHERE "testId" = 'situations';
