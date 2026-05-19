#!/bin/bash
function exists {
    if [ -f "$1" ]; then
        echo "$1 found!"
    else
        echo "$1 does not exist."
        exit 1
    fi
}

function checkValidAddress {
    if [[ "$SERVER_ADDR" = *"YOUR-DOMAIN"* ]]; then
        echo "Please update SERVER_ADDRESS in settings.sh!"
        exit 2
    fi
}

TOML_FILE="./shopify.app.toml"

# Check if file exists
if [ ! -f "$TOML_FILE" ]; then
    echo "File does not exist. Creating it..."
    touch "$TOML_FILE"
else
    echo "$TOML_FILE - File already exists."
fi


exists ./bin/settings.sh
source ./bin/settings.sh
checkValidAddress

yarn
yarn shopify app dev --tunnel-url $SERVER_ADDR --skip-dependencies-installation
# yarn shopify app dev --help
