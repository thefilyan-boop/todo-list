<?php
// Copy this file into htdocs as todo-db-config.php.
// .htaccess denies direct HTTP access to this file; never commit the real config.
return [
    'host' => 'YOUR_MYSQL_HOST',
    'port' => 3306,
    'database' => 'YOUR_DATABASE_NAME',
    'username' => 'YOUR_DATABASE_USERNAME',
    'password' => 'SET_THIS_IN_THE_HOSTING_FILE_MANAGER',
    // Generate a separate random value (32+ characters) for rate-limit hashing.
    'rate_key' => 'REPLACE_WITH_A_RANDOM_SECRET_OF_AT_LEAST_32_CHARACTERS',
];
