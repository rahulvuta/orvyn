#!/bin/sh
# Makes a fresh copy of the demo shop as its own Git repository.
set -e
here=$(cd "$(dirname "$0")" && pwd)
to=${1:?Say where to put it, for example: demo/new-shop.sh ~/shop}
if [ -e "$to" ]; then echo "$to already exists." >&2; exit 1; fi
cp -R "$here/shop" "$to"
cd "$to"
git init -q -b main
git add .
git -c user.name=Shop -c user.email=shop@localhost commit -q --no-gpg-sign -m 'A small shop'
echo "Ready: $(pwd)"
