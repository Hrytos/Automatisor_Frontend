// @ts-nocheck
/** Minimal SMTPS (port 465) sender for SES. Avoids nodemailer on Edge. */

export async function sendSesMail({
  to,
  subject,
  text,
  html,
}: {
  to: string
  subject: string
  text: string
  html: string
}) {
  const user = Deno.env.get('SES_SMTP_USER')
  const pass = Deno.env.get('SES_SMTP_PASSWORD')
  if (!user || !pass) {
    throw new Error('SES_SMTP_USER and SES_SMTP_PASSWORD must be set as function secrets.')
  }

  const hostname = Deno.env.get('SES_SMTP_HOST') || 'email-smtp.us-east-1.amazonaws.com'
  const fromEmail = Deno.env.get('SES_FROM_EMAIL') || 'notifications@automatisor.com'
  const fromName = Deno.env.get('SES_FROM_NAME') || 'Automatisor'
  const from = `${fromName} <${fromEmail}>`

  const conn = await Deno.connectTls({ hostname, port: 465 })
  try {
    await expect(conn, '220')
    await send(conn, `EHLO automatisor.com`)
    await expect(conn, '250')
    await send(conn, 'AUTH LOGIN')
    await expect(conn, '334')
    await send(conn, btoa(user))
    await expect(conn, '334')
    await send(conn, btoa(pass))
    await expect(conn, '235')
    await send(conn, `MAIL FROM:<${fromEmail}>`)
    await expect(conn, '250')
    await send(conn, `RCPT TO:<${to}>`)
    await expect(conn, '250')
    await send(conn, 'DATA')
    await expect(conn, '354')

    const boundary = `bnd_${crypto.randomUUID()}`
    const payload = [
      `From: ${from}`,
      `To: ${to}`,
      `Subject: ${subject}`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      text,
      `--${boundary}`,
      'Content-Type: text/html; charset=utf-8',
      '',
      html,
      `--${boundary}--`,
      '.',
    ].join('\r\n')
    await send(conn, payload)
    await expect(conn, '250')
    await send(conn, 'QUIT')
  } finally {
    try {
      conn.close()
    } catch {
      // ignore
    }
  }
}

async function send(conn: Deno.TlsConn, line: string) {
  await conn.write(new TextEncoder().encode(`${line}\r\n`))
}

async function readAll(conn: Deno.TlsConn) {
  const decoder = new TextDecoder()
  let text = ''
  const buf = new Uint8Array(2048)
  while (true) {
    const n = await conn.read(buf)
    if (n === null) break
    text += decoder.decode(buf.subarray(0, n))
    if (/\r\n$/.test(text)) {
      const last = text.trim().split(/\r\n/).pop() || ''
      if (/^\d{3}(?: |$)/.test(last) && !/^\d{3}-/.test(last)) break
    }
  }
  return text
}

async function expect(conn: Deno.TlsConn, code: string) {
  const text = await readAll(conn)
  if (!text.includes(code)) {
    throw new Error(`SMTP unexpected response (wanted ${code}): ${text.trim().slice(0, 240)}`)
  }
  return text
}
