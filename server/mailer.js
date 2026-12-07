import nodemailer from 'nodemailer';

let transporter = null;

function getTransporter() {
  if (transporter) return transporter;
  const host = process.env.MAGIC_MAIL_HOST;
  const port = Number(process.env.MAGIC_MAIL_PORT || 465);
  const user = process.env.MAGIC_MAIL_USER;
  const pass = process.env.MAGIC_MAIL_PASSWORD;
  if (!host || !user || !pass) return null;
  transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
  });
  return transporter;
}

export const mailEnabled = () => getTransporter() !== null;

export async function sendMagicLink(to, link, palier) {
  const t = getTransporter();
  if (!t) throw new Error('Envoi email non configure (variables MAGIC_MAIL_*)');
  await t.sendMail({
    from: `jcode.store <${process.env.MAGIC_MAIL_USER}>`,
    to,
    subject: 'Votre accès au Studio Marketing jcode.store',
    text: `Bonjour,\n\nMerci pour votre abonnement ${palier}.\nVoici votre lien d'accès personnel :\n${link}\n\nNe le partagez pas.\n\njcode.store`,
    html: `<p>Bonjour,</p><p>Merci pour votre abonnement <b>${palier}</b>.</p><p><a href="${link}">Accéder au Studio Marketing</a></p><p>Ne partagez pas ce lien.</p><p>jcode.store</p>`,
  });
}

export async function sendAlert(subject, text) {
  const t = getTransporter();
  if (!t) { console.error('[ALERTE]', subject, text); return; }
  try {
    await t.sendMail({
      from: `jcode.store <${process.env.MAGIC_MAIL_USER}>`,
      to: process.env.ALERT_EMAIL || process.env.MAGIC_MAIL_USER,
      subject: '[JCODE ALERTE] ' + subject,
      text,
    });
  } catch (err) {
    console.error('[ALERTE] envoi echoue:', err?.message);
  }
}

export async function sendAuditRequest({ email, site, analysis, lang }) {
  const t = getTransporter();
  if (!t) throw new Error('Envoi email non configure (variables MAGIC_MAIL_*)');
  const oneLine = (s) => String(s).replace(/[\r\n]+/g, ' ').slice(0, 200);
  await t.sendMail({
    from: `jcode.store <${process.env.MAGIC_MAIL_USER}>`,
    to: process.env.AUDIT_EMAIL || 'contact@jcode.store',
    replyTo: email,
    subject: '[Audit complet 400 EUR] ' + oneLine(site),
    text: `Nouvelle demande d'audit complet (langue : ${lang})\n\nSite : ${site}\nE-mail : ${email}\n\n--- Résultat de l'analyse fourni par le visiteur ---\n${analysis || '(aucun résultat fourni)'}\n`,
  });
}

export async function sendVideoDelivery(to, link, lang = 'fr') {
  const t = getTransporter();
  if (!t) throw new Error('Envoi email non configure (variables MAGIC_MAIL_*)');
  const TEXTS = {
    fr: { subject: 'Votre vidéo jcode.store est prête', hello: 'Bonjour,', body: 'Votre vidéo est prête. Vous pouvez la télécharger ici (lien valable 7 jours) :', cta: 'Télécharger ma vidéo', bye: 'Merci pour votre confiance.' },
    en: { subject: 'Your jcode.store video is ready', hello: 'Hello,', body: 'Your video is ready. You can download it here (link valid for 7 days):', cta: 'Download my video', bye: 'Thank you for your trust.' },
    zh: { subject: '您的 jcode.store 视频已完成', hello: '您好，', body: '您的视频已完成。您可以在此下载（链接 7 天内有效）：', cta: '下载我的视频', bye: '感谢您的信任。' },
    nl: { subject: 'Uw jcode.store-video is klaar', hello: 'Hallo,', body: 'Uw video is klaar. U kunt hem hier downloaden (link 7 dagen geldig):', cta: 'Mijn video downloaden', bye: 'Bedankt voor uw vertrouwen.' },
  };
  const x = TEXTS[lang] || TEXTS.fr;
  await t.sendMail({
    from: `jcode.store <${process.env.MAGIC_MAIL_USER}>`,
    to,
    subject: x.subject,
    text: `${x.hello}\n\n${x.body}\n${link}\n\n${x.bye}`,
    html: `<p>${x.hello}</p><p>${x.body}</p><p><a href="${link}">${x.cta}</a></p><p>${x.bye}</p>`,
  });
}
