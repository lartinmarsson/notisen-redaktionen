#!/usr/bin/env bash
# Skickar arbetsträdet (spårade + nya, ej ignorerade filer) till /opt/redaktionen-test/src på furulabs.
# Filer som finns på servern men inte lokalt tas bort (utom node_modules, som installeras där).
set -euo pipefail
REPO="C:/Users/marti/OneDrive/Skrivbord/Claude/notisen-redaktionen"
SSH=(ssh -i "$HOME/.ssh/furulabs_vps" -o IdentitiesOnly=yes root@145.223.116.96)
cd "$REPO"
LIST=$(mktemp)
git ls-files --cached --others --exclude-standard -z | xargs -0 -I{} sh -c 'test -e "{}" && printf "%s\n" "{}"' > "$LIST"
tar -cf - -T "$LIST" | "${SSH[@]}" 'mkdir -p /opt/redaktionen-test/src && cd /opt/redaktionen-test/src && tar -xf - && find . -name "*.sh" -not -path "*/node_modules/*" -exec sed -i "s/\r\$//" {} + && echo uppackat'
# Rensa filer som inte längre finns lokalt
"${SSH[@]}" 'cd /opt/redaktionen-test/src && find . -type f -not -path "*/node_modules/*" -not -path "./.pnpm-store/*" -not -path "./.testlogs/*" -not -path "*/.next*/*" -not -path "*/.e2e-data/*" -not -path "*/test-results/*" -not -name ".e2e-hub*" -not -path "./.env" -not -path "./.env.demo" -not -path "./data/*" | sed "s|^\./||" | sort' > "$LIST.remote"
sort "$LIST" > "$LIST.local"
comm -23 "$LIST.remote" "$LIST.local" > "$LIST.gone"
if [ -s "$LIST.gone" ]; then
  echo "tar bort $(wc -l < "$LIST.gone") filer på servern:"
  head -20 "$LIST.gone" | sed "s/^/  /"
  "${SSH[@]}" 'cd /opt/redaktionen-test/src && xargs -d "\n" rm -f' < "$LIST.gone"
fi
rm -f "$LIST" "$LIST.remote" "$LIST.local" "$LIST.gone"
