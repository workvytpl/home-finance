import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export const newToken = (): string => randomBytes(32).toString('base64url');
export const hashToken = (t: string): string => createHash('sha256').update(t).digest('hex');

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scryptAsync(pw, salt, 64)).toString('hex')}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [salt, key] = stored.split(':');
  const expected = Buffer.from(key ?? '', 'hex');
  const actual = await scryptAsync(pw, Buffer.from(salt ?? '', 'hex'), 64);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

// The most-used passwords of 8+ characters (shorter ones are refused anyway). Compared without case.
// shortcut: a short built-in list, not a breach database; enough to stop the obvious guesses.
const COMMON = new Set(`password password1 password12 password123 password1234 passw0rd p@ssword p@ssw0rd p@ssword1 p@ssword123 password! password@123
12345678 123456789 1234567890 0123456789 87654321 987654321 9876543210 11111111 111111111 1111111111 00000000 000000000 12341234 11223344 12121212
123123123 123321123 147258369 159753456 123456789a 123456789q 1234567890q 1q2w3e4r 1q2w3e4r5t 1q2w3e4r5t6y 1qaz2wsx 1qaz2wsx3edc 1qazxsw2 zaq12wsx zaq1zaq1
qwertyui qwertyuiop qwerty123 qwerty1234 qwerty12 qwertyu1 qwer1234 asdfghjk asdfghjkl asdf1234 zxcvbnm1 zxcvbnmm abcd1234 abcdefgh abcdefg1 abc12345
abc123456 a1b2c3d4 aa123456 aaaaaaaa iloveyou iloveyou1 iloveyou123 sunshine sunshine1 princess princess1 football football1 baseball basketball
superman batman123 starwars whatever trustno1 letmein1 letmein123 welcome1 welcome123 welcome@123 admin123 admin1234 administrator admin@123 changeme
monkey123 dragon123 master123 shadow123 michael1 jennifer computer internet mercedes chocolate butterfly charlie1 jordan23 liverpool chelsea1 arsenal1
manchester spiderman pokemon1 minecraft football123 lovely123 loveme123 myspace1 secret123 hello123 hello1234 hellohello test1234 test12345 testtest
india123 india@123 bharat123 krishna123 ganesh123 sairam123 omsairam jaihind123 hindustan mumbai123 chennai123 delhi1234 bangalore kolkata123
cricket123 sachin10 dhoni007 virat18 pakistan veedupay veedupay1 veedupay123 vteamtech qazwsxedc qweasdzxc 1234qwer 1234abcd 12qwaszx q1w2e3r4
q1w2e3r4t5 asd12345 zxc12345 xxxxxxxx 88888888 99999999 66666666 77777777 55555555 44444444 33333333 22222222 12344321 10203040 11112222
iloveindia mypassword newpassword yourpassword passpass default1 access14 freedom1 ginger123 summer2025 summer2026 winter2025 winter2026
december december1 november january1 password2025 password2026 password@2025 password@2026`.split(/\s+/).filter(Boolean));

/** A reason the new password is not acceptable, or null. Used wherever a password is set. */
export function weakPassword(pw: string): string | null {
  if (pw.length < 8) return 'Use at least 8 characters.';
  if (COMMON.has(pw.toLowerCase()) || /^(.)\1+$/.test(pw)) return 'That password is too common and easy to guess. Choose another.';
  return null;
}
