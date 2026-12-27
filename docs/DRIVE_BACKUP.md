# Encrypted backups to Google Drive

The files are encrypted on your machine (or on the runner) and only the encrypted parts are
uploaded to a **separate** Gmail account's Drive.

`.github/workflows/drive-backup.yml` backs up the whole private storage every week with
`gallery/pipeline/storage_backup.py`. Until the secrets below exist, it does nothing.

It is incremental: it lists the storage, downloads only the files that are new or changed, and adds
them to `Smriti backups (storage)`:

- `pack-YYYY-MM-DD-NNN`: new or changed files of one run, at most about 200 MB each
- `snap-YYYY-MM-DD`: which pack holds each file that existed that day

The newest 8 snaps are kept with every pack they need. When a file is deleted from the storage, the
pack that held it is rewritten without it (from the Drive copy, not the storage), so the deleted file
is gone from the backups after 8 more runs. So Drive holds about one copy of the data plus 8 weeks of
changes, and a quiet week downloads nothing from the storage. The first run reuses the newest full copy
in `Smriti backups`. A run stops without changing anything if the storage suddenly lists under half the
files of the last backup.

`gallery/pipeline/drive_backup.py` makes a full copy of any folder, for photos that are only on a PC
(below). Full copies of the storage made before the incremental backup stay in `Smriti backups`; open
them with `drive_backup.py`, and delete them once the new backup has run and verified.

## Setup (once)

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project and
   enable the **Google Drive API**.
2. Open **Google Auth Platform**. Set up the consent screen (audience: External).
3. Under **Audience**, press **Publish app** so it is *In production*. In *Testing*
   mode refresh tokens expire after 7 days and backups stop working.
4. Under **Clients**, create an OAuth client of type **Desktop app** and download its
   JSON. Keep that file outside the repository.
5. Install the requirements and the GitHub CLI (`gh auth login`), then run:

   ```
   cd gallery/pipeline
   python drive_backup.py login C:\path\outside\repo\client.json
   ```

   Sign in with the **separate** Gmail account. This stores `DRIVE_CLIENT_ID`,
   `DRIVE_CLIENT_SECRET` and `DRIVE_REFRESH_TOKEN` as GitHub secrets. Nothing is
   printed or saved to disk. The app can only see files it created itself.

## The password

**Do not overwrite the existing `RECOVERY_BACKUP_PASSWORD` GitHub secret.** It already
protects the recovery backups used by the repository's workflows. Replacing it makes
those unreadable unless they are first decrypted and encrypted again.

Give Drive backups their own password:

```
python drive_backup.py new-password C:\path\outside\repo\drive-password.txt
cmd /c "gh secret set DRIVE_BACKUP_PASSWORD < C:\path\outside\repo\drive-password.txt"
```

The script reads the password from `RECOVERY_BACKUP_PASSWORD`, so the backup job maps
the new secret to that name for its own step only:

```yaml
env:
  RECOVERY_BACKUP_PASSWORD: ${{ secrets.DRIVE_BACKUP_PASSWORD }}
  DRIVE_CLIENT_ID: ${{ secrets.DRIVE_CLIENT_ID }}
  DRIVE_CLIENT_SECRET: ${{ secrets.DRIVE_CLIENT_SECRET }}
  DRIVE_REFRESH_TOKEN: ${{ secrets.DRIVE_REFRESH_TOKEN }}
```

Save the password in a password manager, and ideally on paper somewhere safe at the
school. GitHub secrets cannot be read back, so they are not a copy you can use.

**If the password is lost, the backups cannot be opened.** Nobody can recover it,
Google included. If the GitHub secret still exists, run the `restore` action above first. Make a new password and take a new backup from the live data at once.

## Full-size photos on a PC

Photos that exist only on a computer are not in the private storage, so back them up once from
that computer, as their own set:

```
$env:RECOVERY_BACKUP_PASSWORD = Get-Content -Raw C:\path\outside\repo\drive-password.txt
python drive_backup.py backup D:\path\to\photos --set photos --client-file C:\path\outside\repo\client.json
```

Use `--set photos` with `verify`, `list` and `restore` too.

## Check and restore the storage backup on a PC

In PowerShell, from `gallery/pipeline`, with `RECOVERY_BACKUP_PASSWORD` and the three `DRIVE_*`
variables set:

```
python storage_backup.py verify
python storage_backup.py restore D:\restored --name snap-YYYY-MM-DD
```

## Restore on GitHub, without the password at hand

GitHub keeps its own copy of the password secret, which cannot be read back but can be used. In the
repository open **Actions > Encrypted backup to Google Drive > Run workflow**, then choose
`verify` to test the newest backup or `restore` to unpack it into `restored/<time>/` in the
private storage. Live files are never overwritten. Delete `restored/` when you are done: it is a full
copy, including photos that were removed from the site after the backup. This does not replace saving the password:
it stops working if the repository or its secrets are deleted.

## Check and restore a full copy on a PC

In PowerShell, from `gallery/pipeline`:

```
$env:RECOVERY_BACKUP_PASSWORD = Get-Content -Raw C:\path\outside\repo\drive-password.txt
python drive_backup.py verify --client-file C:\path\outside\repo\client.json
python drive_backup.py list --client-file C:\path\outside\repo\client.json
python drive_backup.py restore D:\restored --client-file C:\path\outside\repo\client.json
```

`--client-file` opens a sign-in page each time. `restore` takes the newest complete
backup; add `--name smriti-YYYY-MM-DD` for an older one. The destination must be empty
or not exist, and should be outside the repository because it holds private data.
Run `verify` now and then: a backup is only useful if it restores.

If the OAuth client is gone, download one `smriti-YYYY-MM-DD` folder from Drive in the
browser (for a storage backup, the snap and every pack its `index.json` names), delete
`complete.json`, and run for each:

```
python encrypted_backup.py unpack <downloaded folder> <destination>
```

## When it stops working

A sign-in error (`RefreshError`) means the token was revoked, the account password
changed, or the app was left in *Testing*. Run `login` again.
