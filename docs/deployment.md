# Deployment and backup

## Independent production environment

Create a separate PostgreSQL project on [Neon Free](https://neon.com/pricing) and a [Vercel Hobby](https://vercel.com/docs/plans/hobby) Flask project. Use a Vercel-provided HTTPS hostname. Confirm the actual plans and included usage in both dashboards before deployment. Use independent resources and avoid sharing credentials with other applications.

1. Install `requirements.txt` on the administrative computer. Set `DATABASE_DIRECT_URL` in an ignored local configuration. Run `python manage.py migrate`. Test changes against a separate database before production.
2. Set Vercel Production secrets `DATABASE_URL` using the Neon pooler connection string, `SESSION_SECRET` using independent cryptographically random content, and `SGDB_API_KEY` if permitted by your provider. Leave the direct database URL and the backup encryption key on the administrative computer.
3. Deploy a clean tracked source tree to the independent Flask project. For CLI deployment, stage the source from its exact commit and copy the contents of `static/` to `public/static/` in that staging directory. The latter is generated and can be served by the CDN. Retain `templates/` in the Flask application. Keep private files out of the staging directory.
4. Verify HTTPS, registration, account isolation, save confirmation, and private board access. Do not add a live hostname, usage screenshots with personal data, or project credentials to the public repo.

## Initialize an administrator

Use `python manage.py import-owner <private-json> --year <year> --username <name> --setup-file <private-path>` for a version 2 archive with one year. It creates a hidden administrator and draft, preserves the tier order and metadata, and verifies the hydrated cover bytes and records before and after commit. An existing unrelated account or different board causes the command to stop. For a new community with no rankings, prepare a version 2 archive with five empty tiers.

The account has no password yet. Open `/activate` on the deployment and enter the one-time code from the private setup file. Choose a personal password there. The code expires after seven days and is invalid after use. `python manage.py owner-code --username <name> --setup-file <new-private-path>` creates a replacement locally.

## Backups

- **Readable community archive.** On the administrator page select **备份全部数据**. This includes hidden accounts, drafts, game metadata, tier arrangement and embedded art. It omits credentials and password hashes. Keep the file private.
- **Encrypted disaster recovery.** Install PostgreSQL client tools compatible with the server major version. Set `PG_BIN` if they are outside PATH. Generate a unique Fernet key, store it in a separate private settings file, and set `GTL_BACKUP_KEY`. Run `python manage.py backup` to write a timestamped encrypted PostgreSQL dump under the ignored `backups/` directory. The tool verifies encryption and the dump archive before recording the backup timestamp. Preserve the encryption key separately from copied backups.
- **Scheduled Windows backup.** Run the same command under Task Scheduler using the owner's Windows account and the project's working directory. Configure Python and the private settings under that account. The PC must be on for local tasks to run. Retain multiple timestamped versions.
- **Recovery test.** Point `GTL_RESTORE_DATABASE_URL` at a separate, empty test database. Run `python manage.py restore <encrypted-file>`. Verify logins, user–board ownership, visibility, counts, order and images before relying on a restored system. The recovery command rejects the configured source database and nonempty targets.

The original application remains usable in single-browser mode when no database is configured locally. The hosted application's content, including account privacy and the latest successful edits, lives in PostgreSQL.

For community search, use only the official SteamGridDB API with a server-side key, bounded caching and per-account rate limiting. The public terms limit use to personal, noncommercial access and restrict redistribution. A numeric free quota and a blanket right to redistribute art are not stated by the public materials. See the [SteamGridDB terms](https://www.steamgriddb.com/terms).
