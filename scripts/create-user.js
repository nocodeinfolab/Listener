import readline from 'node:readline';
import bcrypt from 'bcryptjs';
import { query, close } from '../src/db.js';

function ask(question, hidden = false) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });
    let muted = false;
    rl._writeToOutput = (s) => {
      if (!muted) rl.output.write(s);
    };
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
    muted = hidden;
  });
}

async function main() {
  const { rows: accounts } = await query(`SELECT id, name FROM accounts ORDER BY id`);
  console.log('Accounts:');
  for (const a of accounts) console.log(`  ${a.id}  ${a.name}`);

  const accountId = await ask('Account id: ');
  if (!accounts.some((a) => String(a.id) === accountId)) throw new Error('Unknown account id');

  const email = (await ask('Email: ')).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('That does not look like an email');

  const name = await ask('Name: ');
  if (!name) throw new Error('Name is required');

  const role = (await ask('Role (admin/member) [member]: ')) || 'member';
  if (!['admin', 'member'].includes(role)) throw new Error('Role must be admin or member');

  const pw1 = await ask('Password (min 10 characters, hidden): ', true);
  if (pw1.length < 10) throw new Error('Password must be at least 10 characters');
  const pw2 = await ask('Repeat password: ', true);
  if (pw1 !== pw2) throw new Error('Passwords do not match');

  const hash = await bcrypt.hash(pw1, 12);
  await query(
    `INSERT INTO users (account_id, email, name, password_hash, role)
     VALUES ($1, $2, $3, $4, $5)`,
    [accountId, email, name, hash, role]
  );
  console.log(`Created ${role} ${email} on account ${accountId}.`);
}

main()
  .catch((e) => {
    console.error(e.code === '23505' ? 'That email already exists.' : e.message);
    process.exitCode = 1;
  })
  .finally(close);