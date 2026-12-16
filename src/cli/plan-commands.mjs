// Paid-plan commands: plan (billing + license), cloud (encrypted sync), team (shared vaults, roles),
// support, skill packs and long-term savings history. Network only when one of these runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PRICES = { pro: 'Pro · $9/month', team: 'Team · $20/seat/month' };
const FEATURE_HINT = {
  cloud_sync: 'onecontext cloud enable',
  skill_packs: 'onecontext skill packs',
  savings_history: 'onecontext savings --history',
  priority_support: 'onecontext support "<message>"',
  team_vaults: 'onecontext team vault create <name>',
  team_playbooks: 'onecontext teach --scope team ...',
  strict_redaction: 'onecontext team policy --strict on',
  access_controls: 'onecontext team invite <email> --role member|viewer|admin',
};
const ALL_FEATURES = ['cloud_sync', 'skill_packs', 'savings_history', 'priority_support', 'team_vaults', 'team_playbooks', 'strict_redaction', 'access_controls'];
const day = (iso) => (iso ? String(iso).slice(0, 10) : '-');
const k = (n) => (Math.abs(n) >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : Math.abs(n) >= 1e4 ? Math.round(n / 1e3) + 'k' : Math.abs(n) >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n));

export function makePlanCommands({ core, home, version, openBrowser, projectDirFor }) {
  const lic = () => core('core/license.mjs');
  const cloud = () => core('core/cloud-sync.mjs');
  const pendingFile = () => path.join(home(), 'pending-checkout.json');

  async function reindex(results) {
    const touched = (results || []).filter((r) => r.touchedLocal && r.dir);
    if (!touched.length) return;
    const idx = await core('core/index-db.mjs');
    const db = idx.openIndexDb();
    try { idx.syncAllVaults(db, projectDirFor()); } finally { db.close?.(); }
  }

  function printSync(out, res) {
    for (const r of res.results) {
      if (r.waitingForKey) { out(`  ${r.vault.padEnd(34)} waiting for a teammate who holds the vault key to sync once`); continue; }
      if (r.error) { out(`  ${r.vault.padEnd(34)} ${r.error}`); continue; }
      const parts = [`${r.pushed} pushed`, `${r.pulled} pulled`];
      if (r.deletedRemote) parts.push(`${r.deletedRemote} deleted remotely`);
      if (r.deletedLocal) parts.push(`${r.deletedLocal} deleted locally`);
      if (r.conflicts) parts.push(`${r.conflicts} sync conflicts`);
      if (r.sharedKeys) parts.push(`vault key shared with ${r.sharedKeys} teammate(s)`);
      if (r.readOnly) parts.push('read-only (viewer)');
      out(`  ${String(r.vault).slice(0, 34).padEnd(34)} ${parts.join(', ')}`);
      for (const rel of r.conflictFiles || []) out(`    Merge the remote copy at ${path.join(r.dir,rel)}, then remove that copy to resume syncing this page.`);
      for (const b of r.blocked || []) out(`    blocked by strict secret guardrail: ${b.rel} (${b.reason}). Remove the secret, then sync again.`);
    }
  }

  async function activateKey(key, { out, fetchImpl }) {
    const L = await lic();
    const prev = L.readLicense();
    if (prev?.key && prev.key !== key) L.writeLicense({ ...prev, previousKey: prev.key });
    const r = await L.verify({ key, fetchImpl, version });
    const e = r.entitlement;
    out(`activated: OneContext ${e.plan === 'free' ? 'Free' : e.plan === 'pro' ? 'Pro' : 'Team'}${e.entitled ? '' : ` (subscription ${e.status})`} for ${e.email}${e.role && e.plan === 'team' ? ` (${e.role})` : ''}`);
    return r;
  }

  /* ================================================================ plan */
  async function cmdPlan(args, io) {
    const { out, err, fetchImpl } = io;
    const L = await lic();
    const [sub = 'status', ...rest] = args.positionals;

    if (sub === 'status' || sub === 'refresh') {
      // A checkout started without waiting (or interrupted) finishes here.
      let pending = null;
      try { pending = JSON.parse(fs.readFileSync(pendingFile(), 'utf8')); } catch { /* none */ }
      if (pending?.claim && !L.licenseKey()) {
        try {
          const c = await L.api('GET', `checkout/claim?claim=${encodeURIComponent(pending.claim)}`, undefined, { auth: false, fetchImpl });
          if (c.status === 'ready') { await activateKey(c.licenseKey, { out, fetchImpl }); fs.rmSync(pendingFile(), { force: true }); }
        } catch (e) { if (e.status === 410 || e.status === 404) fs.rmSync(pendingFile(), { force: true }); }
      }
      const ent = await L.entitlement({ fetchImpl, force: sub === 'refresh' || !!args.values.json, version });
      if (args.values.json) { out(JSON.stringify(ent, null, 2)); return 0; }
      const name = ent.plan === 'team' ? 'Team' : ent.plan === 'pro' ? 'Pro' : 'Free';
      out(`OneContext plan: ${name}${ent.entitled ? ` (${ent.status}${ent.cancelAtPeriodEnd ? `, cancels ${day(ent.currentPeriodEnd)}` : ent.currentPeriodEnd ? `, renews ${day(ent.currentPeriodEnd)}` : ''})` : ''}`);
      if (ent.email) out(`account : ${ent.email}${ent.role ? `  role: ${ent.role}` : ''}${ent.plan === 'team' ? `  seats: ${ent.seats}` : ''}`);
      if (ent.source === 'offline-cache') out(`note    : offline, showing the plan verified at ${L.readLicense()?.verifiedAt} (${ent.error})`);
      if (ent.source === 'revoked') out('note    : this license key was revoked or replaced. Run: onecontext plan activate <new-key>');
      if (ent.subscribedPlan && ent.subscribedPlan !== 'free' && !ent.entitled) out(`note    : your ${ent.subscribedPlan} subscription is ${ent.status}; paid features are paused. Fix billing: onecontext plan manage`);
      out('');
      out('Free (always): local memory & Token Filter, local graph, playbooks & secret redaction, every agent, BYO Postgres');
      for (const f of ALL_FEATURES) {
        const has = ent.features?.includes(f);
        out(`  ${has ? '✓' : '·'} ${L.FEATURE_LABELS[f].padEnd(46)} ${has ? FEATURE_HINT[f] : L.planNeededFor(f) === 'team' ? 'Team' : 'Pro'}`);
      }
      if (ent.plan === 'free') {
        out('');
        out(`Upgrade: onecontext plan buy pro      (${PRICES.pro})`);
        out(`         onecontext plan buy team --seats 5   (${PRICES.team})`);
        out('Paid already? onecontext plan activate <license-key>');
      } else if (ent.plan === 'pro') out('\nManage billing: onecontext plan manage   Team plan: onecontext plan buy team --seats <n>');
      else out('\nManage billing: onecontext plan manage   Seats: onecontext plan seats <n>   Team: onecontext team');
      return 0;
    }

    if (sub === 'buy' || sub === 'subscribe' || sub === 'upgrade') {
      const plan = (rest[0] || 'pro').toLowerCase();
      if (!['pro', 'team'].includes(plan)) { err('usage: onecontext plan buy pro|team [--seats n] [--email you@company.com]'); return 2; }
      const seats = plan === 'team' ? Number(args.values.seats || 2) : 1;
      const claim = randomBytes(32).toString('base64url');
      const r = await L.api('POST', 'checkout', { plan, seats, email: typeof args.values.email === 'string' ? args.values.email : undefined, claim, source: 'cli' }, { auth: false, fetchImpl });
      fs.mkdirSync(home(), { recursive: true, mode: 0o700 });
      fs.writeFileSync(pendingFile(), JSON.stringify({ claim, plan, seats, startedAt: new Date().toISOString() }), { mode: 0o600 });
      out(`${PRICES[plan]}${plan === 'team' ? ` × ${seats} seats = $${20 * seats}/month` : ''}. Secure checkout by Dodo Payments${r.mode === 'test' ? ' (TEST MODE: use card 4242 4242 4242 4242, any future date, CVC 123)' : ''}:`);
      out(`  ${r.url}`);
      if (!args.values['no-browser']) openBrowser(r.url);
      if (args.values['no-wait']) { out('Finish paying in the browser, then run: onecontext plan'); return 0; }
      out('Waiting for payment confirmation (Ctrl+C is safe: run `onecontext plan` later to finish)...');
      const interval = Number(process.env.ONECONTEXT_POLL_MS) || 3000;
      const deadline = Date.now() + (Number(process.env.ONECONTEXT_CHECKOUT_TIMEOUT_MS) || 30 * 60e3);
      while (Date.now() < deadline) {
        await sleep(interval);
        let c;
        try { c = await L.api('GET', `checkout/claim?claim=${encodeURIComponent(claim)}`, undefined, { auth: false, fetchImpl }); } catch (e) { if (e.status === 410) { err(e.message); return 1; } continue; }
        if (c.status !== 'ready') continue;
        fs.rmSync(pendingFile(), { force: true });
        await activateKey(c.licenseKey, { out, fetchImpl });
        out('Your license key is also in your email. Next:');
        out('  onecontext cloud enable        # encrypted sync across your machines');
        if (plan === 'team') out('  onecontext team vault create <name> && onecontext team invite <email>');
        out('  onecontext plan                # everything your plan includes');
        return 0;
      }
      err('Still waiting for the payment. If you paid, run `onecontext plan` in a minute; the key is also emailed to you.');
      return 1;
    }

    if (sub === 'activate') {
      const key = (rest[0] || '').trim();
      if (!/^oc_(live|test)_[A-Za-z0-9]{20,64}$/.test(key)) { err('usage: onecontext plan activate oc_live_...   (the key from your purchase email)'); return 2; }
      await activateKey(key, { out, fetchImpl });
      out('Run `onecontext plan` to see what is unlocked.');
      return 0;
    }

    if (sub === 'manage' || sub === 'portal' || sub === 'billing') {
      const r = await L.api('POST', 'billing/portal', {}, { fetchImpl });
      out(`Billing portal (invoices, payment method, cancel): ${r.url}`);
      if (!args.values['no-browser']) openBrowser(r.url);
      return 0;
    }
    if (sub === 'cancel' || sub === 'resume') {
      const r = await L.api('POST', 'billing/cancel', { undo: sub === 'resume' }, { fetchImpl });
      out(r.cancelAtPeriodEnd ? `cancelled: paid features stay on until ${day(r.currentPeriodEnd)}, then your vaults stay local and free.` : 'resumed: your subscription renews as normal.');
      await L.entitlement({ fetchImpl, force: true, version });
      return 0;
    }
    if (sub === 'seats') {
      const n = Number(rest[0] || args.values.seats);
      if (!Number.isInteger(n)) { err('usage: onecontext plan seats <total-seats>'); return 2; }
      const r = await L.api('POST', 'billing/seats', { seats: n }, { fetchImpl });
      out(`seats: ${r.seats} (${r.used} in use). Billing is prorated by Dodo Payments.`);
      await L.entitlement({ fetchImpl, force: true, version });
      return 0;
    }
    if (sub === 'recover') {
      const email = rest[0] || args.values.email;
      if (!email) { err('usage: onecontext plan recover <email-you-paid-with>'); return 2; }
      const r = await L.api('POST', 'license/recover', { email }, { auth: false, fetchImpl });
      out(r.message);
      return 0;
    }
    if (sub === 'rotate') {
      const r = await L.api('POST', 'license/rotate', {}, { fetchImpl });
      await activateKey(r.licenseKey, { out, fetchImpl });
      out('Old key revoked. Activate the new key on your other machines: onecontext plan activate <key>  (shown once):');
      out(`  ${r.licenseKey}`);
      return 0;
    }
    if (sub === 'logout' || sub === 'deactivate') {
      out(L.clearLicense() ? 'license removed from this machine (your subscription is unchanged)' : 'no license on this machine');
      return 0;
    }
    err(`unknown plan command: ${sub} (status | buy | activate | manage | cancel | resume | seats | recover | rotate | logout)`);
    return 2;
  }

  /* ================================================================ cloud */
  async function cmdCloud(args, io) {
    const { out, err, fetchImpl } = io;
    const C = await cloud();
    const [sub = 'status', ...rest] = args.positionals;
    if (sub === 'enable' || sub === 'on') {
      const r = await C.enableCloud({ recovery: typeof args.values.key === 'string' ? args.values.key : undefined, fetchImpl, version });
      out('cloud sync: on (end-to-end encrypted; the server only stores ciphertext)');
      if (r.created) {
        out('');
        out('Your recovery code. Save it in a password manager: it is the ONLY way to open your synced vaults');
        out('on another machine, and we cannot reset it:');
        out(`  ${r.recoveryCode}`);
        out('On your other machines: onecontext plan activate <license-key> && onecontext cloud enable --key <recovery-code>');
        out('');
      }
      const res = await C.syncCloud({ fetchImpl, version });
      out('first sync:');
      printSync(out, res);
      await reindex(res.results);
      out('The daemon syncs every minute while it runs. Sync now any time: onecontext cloud sync');
      return 0;
    }
    if (sub === 'key' || sub === 'recovery') {
      if (rest[0] === 'import') { args.values.key = rest[1]; return cmdCloud({ ...args, positionals: ['enable'] }, io); }
      const code = C.getRecoveryCode();
      if (!code) { err('cloud sync is not enabled on this device (onecontext cloud enable)'); return 1; }
      out('Recovery code (keep it secret; anyone with it and your license key can read your synced vaults):');
      out(`  ${code}`);
      return 0;
    }
    if (sub === 'sync' || sub === 'push' || sub === 'pull') {
      const L = await lic();
      await L.requireFeature('cloud_sync', { fetchImpl, version });
      const res = await C.syncCloud({ push: sub !== 'pull', pull: sub !== 'push', fetchImpl, version });
      if (args.values.json) { out(JSON.stringify(res, null, 2)); return 0; }
      out(`cloud ${sub}:`);
      printSync(out, res);
      await reindex(res.results);
      return res.results.some((r) => r.blocked?.length) ? 1 : 0;
    }
    if (sub === 'disable' || sub === 'off') {
      out(C.disableCloud().disabled ? 'cloud sync paused on this device (local vaults and cloud copies are untouched; onecontext cloud enable resumes)' : 'cloud sync was not enabled');
      return 0;
    }
    if (sub === 'status') {
      const cfg = C.getCloudConfig();
      const L = await lic();
      const ent = await L.entitlement({ fetchImpl, version });
      const info = { enabled: !!cfg?.syncKey && !cfg.paused, plan: ent.plan, entitled: ent.features?.includes('cloud_sync'), lastSyncAt: cfg?.lastSyncAt || null, lastError: cfg?.lastError || null, role: cfg?.role || null, policy: cfg?.policy || null, teamVaults: C.listTeamVaults().map((v) => ({ name: v.name, dir: v.dir, canWrite: v.canWrite })) };
      if (args.values.json) { out(JSON.stringify(info, null, 2)); return 0; }
      out(`cloud sync : ${info.enabled ? 'on' : cfg?.paused ? 'paused' : 'off'}${info.entitled ? '' : '  (needs Pro: onecontext plan buy pro)'}`);
      out(`last sync  : ${info.lastSyncAt || 'never'}${info.lastError ? `  (last error: ${info.lastError})` : ''}`);
      for (const v of info.teamVaults) out(`team vault : ${v.name}  ${v.canWrite ? 'read/write' : 'read-only'}  ${v.dir}`);
      if (info.policy?.strictRedaction !== undefined && info.teamVaults.length) out(`guardrail  : strict secret redaction ${info.policy.strictRedaction ? 'on' : 'off'} for team vaults`);
      return 0;
    }
    err(`unknown cloud command: ${sub} (enable | status | sync | push | pull | key | disable)`);
    return 2;
  }

  /* ================================================================ team */
  async function cmdTeam(args, io) {
    const { out, err, fetchImpl } = io;
    const L = await lic();
    const C = await cloud();
    const [sub = 'status', ...rest] = args.positionals;
    const ensureCloud = async () => {
      if (C.cloudEnabled()) return null;
      const r = await C.enableCloud({ fetchImpl, version });
      return r.created ? r.recoveryCode : null;
    };

    if (sub === 'join') {
      const code = rest[0];
      if (!code) { err('usage: onecontext team join ocinv_...'); return 2; }
      const r = await L.api('POST', 'team/join', { code }, { auth: false, fetchImpl });
      await activateKey(r.licenseKey, { out, fetchImpl });
      const recovery = await ensureCloud();
      if (recovery) {
        out('Your personal recovery code (save it in a password manager; needed to add another machine):');
        out(`  ${recovery}`);
      }
      const res = await C.syncCloud({ fetchImpl, version });
      printSync(out, res);
      await reindex(res.results);
      out(`Joined as ${r.role}. Team vaults appear in every agent session; the daemon keeps them in sync.`);
      return 0;
    }

    await L.requireFeature('team_vaults', { fetchImpl, version });
    if (sub === 'status' || sub === 'members' || sub === 'list') {
      const t = await L.api('GET', 'team', undefined, { fetchImpl });
      if (args.values.json) { out(JSON.stringify(t, null, 2)); return 0; }
      out(`team: ${t.account.seatsUsed}/${t.account.seats} seats used · strict secret guardrail ${t.account.policy?.strictRedaction === false ? 'off' : 'on'} · you are ${t.me.role}`);
      out('members:');
      for (const m of t.members) out(`  ${m.email.padEnd(34)} ${m.role.padEnd(7)} vaults: ${m.role === 'owner' || m.role === 'admin' ? 'all' : (m.vaults || []).join(', ') || '-'}${m.syncReady ? '' : '  (not synced yet)'}`);
      if (t.invites.length) { out('pending invites:'); for (const i of t.invites) out(`  ${i.email.padEnd(34)} ${i.role.padEnd(7)} expires ${day(i.expires)}`); }
      out('vaults:');
      if (!t.vaults.length) out('  none yet: onecontext team vault create <name>');
      for (const v of t.vaults) out(`  ${v.name.padEnd(24)} ${v.pages} pages`);
      return 0;
    }
    if (sub === 'vault' || sub === 'vaults') {
      const [action = 'list', name] = rest;
      if (action === 'create') {
        if (!name) { err('usage: onecontext team vault create <name>'); return 2; }
        const recovery = await ensureCloud();
        if (recovery) { out('Your recovery code (save it; needed on other machines):'); out(`  ${recovery}`); }
        const v = await C.createTeamVault(name, { fetchImpl });
        const res = await C.syncCloud({ only: 'team', fetchImpl, version });
        await reindex(res.results);
        out(`created team vault "${v.name}". Add playbooks: onecontext teach --scope team --vault ${v.name} --title "..." --steps "..."`);
        out(`Invite people: onecontext team invite <email> --vaults ${v.name}`);
        return 0;
      }
      if (action === 'delete') {
        const t = await L.api('GET', 'team', undefined, { fetchImpl });
        const v = t.vaults.find((x) => x.name.toLowerCase() === String(name || '').toLowerCase());
        if (!v) { err(`no team vault "${name}"`); return 1; }
        await L.api('POST', 'team/vaults/delete', { vaultId: v.id }, { fetchImpl });
        out(`deleted team vault "${v.name}" from the cloud (local copies on each machine are kept)`);
        return 0;
      }
      return cmdTeam({ ...args, positionals: ['status'] }, io);
    }
    if (sub === 'invite') {
      const email = rest[0];
      if (!email) { err('usage: onecontext team invite <email> [--role member|viewer|admin] [--vaults a,b]'); return 2; }
      const vaults = typeof args.values.vaults === 'string' ? args.values.vaults.split(',').map((s) => s.trim()).filter(Boolean) : [];
      const r = await L.api('POST', 'team/invites', { email, role: args.values.role || 'member', vaults }, { fetchImpl });
      out(`invited ${r.email} as ${r.role}${r.vaults.length ? ` to ${r.vaults.join(', ')}` : ''}${r.emailed ? ' (email sent)' : ''}`);
      out('They join with:');
      out(`  onecontext team join ${r.code}`);
      return 0;
    }
    if (sub === 'uninvite' || sub === 'revoke-invite') {
      await L.api('POST', 'team/invites/revoke', { invite: rest[0] }, { fetchImpl });
      out(`invite for ${rest[0]} revoked`);
      return 0;
    }
    if (sub === 'role') {
      const [member, role] = rest;
      if (!member || !role) { err('usage: onecontext team role <email> admin|member|viewer'); return 2; }
      const r = await L.api('POST', 'team/members/role', { member, role }, { fetchImpl });
      out(`${r.email} is now ${r.role}`);
      return 0;
    }
    if (sub === 'remove') {
      const r = await L.api('POST', 'team/members/remove', { member: rest[0] }, { fetchImpl });
      out(`removed ${r.removed}: their license is revoked and their access to every team vault is gone`);
      return 0;
    }
    if (sub === 'grant' || sub === 'revoke') {
      const [member, vault] = rest;
      if (!member || !vault) { err(`usage: onecontext team ${sub} <email> <vault>`); return 2; }
      const r = await L.api('POST', 'team/grants', { member, vault, grant: sub === 'grant' }, { fetchImpl });
      out(`${r.email} ${r.granted ? 'can now access' : 'no longer has access to'} "${r.vault}"${r.granted ? ' (the vault key is shared on the next sync)' : ''}`);
      if (r.granted) { const res = await C.syncCloud({ only: 'team', fetchImpl, version }); await reindex(res.results); }
      return 0;
    }
    if (sub === 'policy') {
      const v = args.values.strict;
      if (v === undefined) {
        const t = await L.api('GET', 'team', undefined, { fetchImpl });
        out(`strict secret-redaction guardrail: ${t.account.policy?.strictRedaction === false ? 'off' : 'on'}`);
        return 0;
      }
      const on = !['off', 'false', '0', 'no'].includes(String(v).toLowerCase());
      const r = await L.api('POST', 'team/policy', { strictRedaction: on }, { fetchImpl });
      out(`strict secret-redaction guardrail: ${r.policy.strictRedaction ? 'on (pages that look like they hold secrets are never shared)' : 'off (secrets are still masked by normal redaction)'}`);
      return 0;
    }
    err(`unknown team command: ${sub} (status | vault create|delete | invite | uninvite | role | remove | grant | revoke | policy | join)`);
    return 2;
  }

  /* ================================================================ support */
  async function cmdSupport(args, io) {
    const { out, err, fetchImpl } = io;
    const L = await lic();
    const message = args.positionals.join(' ').trim();
    if (!message) { err('usage: onecontext support "what went wrong" [--email you@company.com]'); return 2; }
    const r = await L.api('POST', 'support', {
      message, subject: typeof args.values.subject === 'string' ? args.values.subject : undefined,
      email: typeof args.values.email === 'string' ? args.values.email : undefined, version, platform: `${process.platform}-${process.arch} node ${process.versions.node}`,
    }, { fetchImpl });
    out(`ticket ${r.ticketId} received (${r.priority === 'priority' ? 'priority support' : 'standard support'}); we reply by email ${r.responseTarget}.`);
    if (r.priority !== 'priority') out('Pro and Team get priority support: onecontext plan buy pro');
    return 0;
  }

  /* ================================================================ skill packs */
  const packsFile = () => path.join(home(), 'skills', 'packs.json');
  const readPacks = () => { try { return JSON.parse(fs.readFileSync(packsFile(), 'utf8')); } catch { return { installed: {}, auto: true }; } };
  const writePacks = (p) => { fs.mkdirSync(path.dirname(packsFile()), { recursive: true, mode: 0o700 }); fs.writeFileSync(packsFile(), JSON.stringify(p, null, 2) + '\n', { mode: 0o600 }); };

  async function installPack(pack, { fetchImpl }) {
    const reg = await core('core/skills-registry.mjs');
    const ids = [], skipped = [];
    for (const s of pack.skills) {
      try {
        const r = await reg.importFromGithub(`${s.repo}/${s.path}`, { skillName: s.skill, fetchImpl, maxFiles: 4 });
        ids.push(...r.imported.map((x) => x.id));
        skipped.push(...r.skipped.map((x) => `${s.skill}: ${x.reason}`));
        if (!r.imported.length && !r.skipped.length) skipped.push(`${s.skill}: not found`);
      } catch (e) { skipped.push(`${s.skill}: ${e.message}`); }
    }
    return { ids, skipped };
  }
  /** Install or update packs. Used by `skill packs install|update` and by the daemon's daily auto-update. */
  async function updatePacks({ fetchImpl, only, force = false, log = () => {} }) {
    const L = await lic();
    const { packs } = await L.api('GET', 'packs', undefined, { fetchImpl });
    const state = readPacks();
    const changed = [];
    for (const p of packs) {
      const have = state.installed[p.id];
      const wanted = only ? only.includes(p.id) || only.includes('all') : !!have;
      if (!wanted || (have && have.version === p.version && !force)) continue;
      log(`${have ? 'updating' : 'installing'} ${p.name} (${p.version})...`);
      const r = await installPack(p, { fetchImpl });
      state.installed[p.id] = { version: p.version, installedAt: new Date().toISOString(), skills: r.ids };
      changed.push({ id: p.id, name: p.name, version: p.version, ...r });
    }
    state.checkedAt = new Date().toISOString();
    writePacks(state);
    return { changed, packs };
  }

  async function cmdSkillPacks(args, io) {
    const { out, err, fetchImpl } = io;
    const L = await lic();
    const [action = 'list', ...ids] = args.positionals;
    await L.requireFeature('skill_packs', { fetchImpl, version });
    if (action === 'list') {
      const { packs } = await L.api('GET', 'packs', undefined, { fetchImpl });
      const state = readPacks();
      if (args.values.json) { out(JSON.stringify({ packs, installed: state.installed }, null, 2)); return 0; }
      for (const p of packs) {
        const have = state.installed[p.id];
        out(`${p.id.padEnd(22)} ${have ? (have.version === p.version ? 'installed' : `update ${have.version} -> ${p.version}`) : 'available'}  ${p.name}: ${p.description}`);
        out(`${''.padEnd(22)} ${p.skills.map((s) => s.skill).join(', ')}`);
      }
      out(`install: onecontext skill packs install <id>|all · updates install automatically (daily) while the daemon runs${state.auto === false ? ' [auto-update off]' : ''}`);
      return 0;
    }
    if (action === 'install' || action === 'add') {
      if (!ids.length) { err('usage: onecontext skill packs install <pack-id>|all'); return 2; }
      const r = await updatePacks({ fetchImpl, only: ids, force: true, log: out });
      if (!r.changed.length) { err(`no pack named ${ids.join(', ')} (see: onecontext skill packs)`); return 1; }
      for (const c of r.changed) {
        out(`  ${c.name}: ${c.ids.length} skill(s) attached`);
        for (const s of c.skipped) out(`    - skipped ${s}`);
      }
      return 0;
    }
    if (action === 'update') {
      const r = await updatePacks({ fetchImpl, log: out });
      out(r.changed.length ? `updated ${r.changed.map((c) => `${c.name} ${c.version}`).join(', ')}` : 'all installed packs are up to date');
      return 0;
    }
    if (action === 'remove') {
      const reg = await core('core/skills-registry.mjs');
      const state = readPacks();
      const have = state.installed[ids[0]];
      if (!have) { err(`pack ${ids[0]} is not installed`); return 1; }
      for (const id of have.skills || []) { try { reg.removeSkill(id); } catch { /* already gone */ } }
      delete state.installed[ids[0]];
      writePacks(state);
      out(`removed pack ${ids[0]}`);
      return 0;
    }
    if (action === 'auto') {
      const state = readPacks();
      state.auto = !['off', 'false', '0'].includes(String(ids[0] || 'on'));
      writePacks(state);
      out(`automatic pack updates: ${state.auto ? 'on' : 'off'}`);
      return 0;
    }
    err(`unknown skill packs command: ${action} (list | install | update | remove | auto on|off)`);
    return 2;
  }

  /* ================================================================ savings history */
  async function pushSavings({ fetchImpl }) {
    const L = await lic();
    const idx = await core('core/index-db.mjs');
    const db = idx.openIndexDb();
    let days;
    try { days = idx.getDailySavings(db); } finally { db.close?.(); }
    return L.api('POST', 'savings/sync', { deviceId: L.deviceId(), days }, { fetchImpl });
  }
  async function cmdSavingsHistory(args, io) {
    const { out, fetchImpl } = io;
    const L = await lic();
    await L.requireFeature('savings_history', { fetchImpl, version });
    await pushSavings({ fetchImpl });
    const months = Number(args.values.months) || 12;
    const h = await L.api('GET', `savings/history?months=${months}`, undefined, { fetchImpl });
    if (args.values.json) { out(JSON.stringify(h, null, 2)); return 0; }
    out(`Token savings history (all your devices, kept in OneContext Cloud) since ${h.total.since || 'today'}:`);
    out('  month     saved      added      net        devices');
    for (const m of h.months) out(`  ${m.month}   ${k(m.saved).padEnd(10)} ${k(m.added).padEnd(10)} ${k(m.net).padEnd(10)} ${m.devices}`);
    out(`  total     ${k(h.total.saved).padEnd(10)} ${k(h.total.added).padEnd(10)} ${k(h.total.net).padEnd(10)} ${h.total.devices}`);
    return 0;
  }

  return { cmdPlan, cmdCloud, cmdTeam, cmdSupport, cmdSkillPacks, cmdSavingsHistory, updatePacks, pushSavings, readPacks };
}
