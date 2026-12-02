import net from 'node:net';

export type Mailer = (to: string, subject: string, html: string) => Promise<void>;

/** Tiny SMTP sender for the local test inbox (Mailpit). Zoho API replaces this later. */
export function smtpMailer(host: string, port: number): Mailer {
  return (to, subject, html) =>
    new Promise((resolve, reject) => {
      const sock = net.connect(port, host);
      let buf = '';
      let waiting: ((code: number) => void) | null = null;
      sock.on('data', (d) => {
        buf += d.toString();
        for (const line of buf.split('\r\n')) {
          if (/^\d{3} /.test(line)) {
            buf = '';
            waiting?.(Number(line.slice(0, 3)));
          }
        }
      });
      sock.on('error', reject);
      const expect = (ok: number) =>
        new Promise<void>((res, rej) => {
          waiting = (code) => (code === ok ? res() : rej(new Error(`SMTP ${code}`)));
        });
      const say = async (line: string, ok: number) => {
        const p = expect(ok);
        sock.write(line + '\r\n');
        await p;
      };
      (async () => {
        await expect(220);
        await say('EHLO hms', 250);
        await say('MAIL FROM:<no-reply@hms.local>', 250);
        await say(`RCPT TO:<${to}>`, 250);
        await say('DATA', 354);
        const body = Buffer.from(html).toString('base64').replace(/(.{76})/g, '$1\r\n');
        await say(
          [
            'From: HMS <no-reply@hms.local>',
            `To: ${to}`,
            `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
            'MIME-Version: 1.0',
            'Content-Type: text/html; charset=utf-8',
            'Content-Transfer-Encoding: base64',
            '',
            body,
            '.',
          ].join('\r\n'),
          250,
        );
        await say('QUIT', 221);
        sock.end();
        resolve();
      })().catch((e) => {
        sock.destroy();
        reject(e);
      });
    });
}
