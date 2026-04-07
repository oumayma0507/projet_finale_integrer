import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import path from 'path'
import { buildConfig } from 'payload'
import { fileURLToPath } from 'url'
import sharp from 'sharp'

import { Users } from './collections/Users'
import { Media } from './collections/Media'
import { AnalysePersonnalite } from './collections/AnalysePersonnalite'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

export default buildConfig({

  cors: [
    'http://127.0.0.1:5500',
    'http://localhost:5500',
    'http://localhost:3001',
  ],

  admin: {
    user: Users.slug,
    importMap: {
      baseDir: path.resolve(dirname),
    },
  },

  endpoints: [
    {
      path: '/chat',
      method: 'post',
      handler: async (req) => {
        try {
          const body = await (req as Request).json()
          const { audioBase64, textMessage, sessionId } = body
          let userText = textMessage

          const GOOGLE_STT_KEY = process.env.GOOGLE_STT_KEY
          const GOOGLE_TTS_KEY = process.env.GOOGLE_TTS_KEY

          // ✅ URL du Chat Trigger n8n (local ou cloud)
          const N8N_CHAT_URL = process.env.N8N_CHAT_URL?.trim()

          if (!N8N_CHAT_URL) {
            console.error('❌ [Payload] N8N_CHAT_URL manquante dans .env')
            return Response.json({ error: 'Configuration serveur incomplète.' }, { status: 500 })
          }

          // ── STT (Audio → Texte) ─────────────────────────────────────
          if (audioBase64) {
            if (!GOOGLE_STT_KEY) {
              return Response.json({ error: 'GOOGLE_STT_KEY manquante.' }, { status: 500 })
            }
            console.log('🎙️ [Payload] Envoi audio à Google STT...')
            const sttResponse = await fetch(
              `https://speech.googleapis.com/v1/speech:recognize?key=${GOOGLE_STT_KEY}`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  config: { encoding: 'WEBM_OPUS', sampleRateHertz: 48000, languageCode: 'fr-FR' },
                  audio: { content: audioBase64 },
                }),
              }
            )
            if (!sttResponse.ok) {
              const errData = await sttResponse.json()
              return Response.json({ error: 'Erreur STT : ' + (errData?.error?.message || 'inconnue') }, { status: 502 })
            }
            const sttData = await sttResponse.json()
            userText = sttData.results?.[0]?.alternatives?.[0]?.transcript || ''
            if (!userText) {
              return Response.json({ error: 'Aucun son détecté. Réessayez.' }, { status: 400 })
            }
            console.log(`🎙️ [Payload] Transcrit : "${userText}"`)
          }

          // ── Appel Chat Trigger n8n ──────────────────────────────────
          // ✅ Le Chat Trigger attend : { chatInput, sessionId }
          console.log(`🧠 [Payload] Envoi au Chat Trigger n8n : "${userText}"`)
          const n8nResponse = await fetch(N8N_CHAT_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chatInput: userText,           // ✅ Format Chat Trigger
              sessionId: sessionId || 'session_default',
            }),
          })

          if (!n8nResponse.ok) {
            console.error(`❌ [Payload] Erreur n8n : status ${n8nResponse.status}`)
            return Response.json(
              { error: `Erreur n8n (${n8nResponse.status}). Vérifiez que le workflow est actif.` },
              { status: 502 }
            )
          }

          // ✅ Le Chat Trigger renvoie { output } ou { text }
          const n8nRawText = await n8nResponse.text()
          console.log('📨 [Payload] Réponse brute n8n :', n8nRawText.substring(0, 200))

          let n8nData: any = {}
          try {
            n8nData = JSON.parse(n8nRawText)
          } catch(e) {
            console.warn('⚠️ [Payload] Réponse n8n non-JSON :', n8nRawText)
            n8nData = { output: n8nRawText }
          }

          // ✅ Compatible Chat Trigger (output) et Webhook (texte)
          const iaText: string =
            n8nData.output   ||
            n8nData.texte    ||
            n8nData.text     ||
            n8nData.message  ||
            n8nData.response ||
            ''

          const isFinished = n8nData.isFinished || iaText.includes('[FIN]') || false
          const cleanText = iaText.replace('[FIN]', '').trim()

          if (!cleanText) {
            console.warn('⚠️ [Payload] Aucun texte reçu de n8n')
            return Response.json(
              { error: 'Aucune réponse reçue. Vérifiez que le workflow n8n est actif.' },
              { status: 502 }
            )
          }

          // ── TTS (Texte IA → Voix) ───────────────────────────────────
          let audioOutputBase64: string | null = null
          if (cleanText && GOOGLE_TTS_KEY && !isFinished) {
            console.log('🔊 [Payload] Génération voix Google TTS...')
            const ttsResponse = await fetch(
              `https://texttospeech.googleapis.com/v1/text:synthesize?key=${GOOGLE_TTS_KEY}`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  input: { text: cleanText },
                  voice: { languageCode: 'fr-FR', name: 'fr-FR-Neural2-B' },
                  audioConfig: { audioEncoding: 'MP3' },
                }),
              }
            )
            if (ttsResponse.ok) {
              const ttsData = await ttsResponse.json()
              audioOutputBase64 = ttsData.audioContent || null
              console.log('🔊 [Payload] Voix générée.')
            } else {
              console.warn('⚠️ [Payload] TTS échoué — voix ignorée.')
            }
          }

          // ── ✅ EXTRACTION ANALYSE BIG FIVE ──
          let analysisData: any = null
          if (isFinished) {
            analysisData = extractAnalysisData(n8nData)
            if (analysisData) {
              console.log('✅ [Payload] Analyse Big Five reçue —', analysisData.traits?.length, 'traits')
            }
          }

          console.log('✅ [Payload] Réponse envoyée au frontend.')

          return Response.json({
            userText,
            iaText:      cleanText,
            audioBase64: audioOutputBase64,
            isFinished,
            analysisData,
            messageType: isFinished && analysisData ? 'analysis' : isFinished ? 'end' : 'chat',
          })

        } catch (error) {
          console.error('❌ [Payload] Erreur serveur :', error)
          return Response.json({ error: 'Erreur serveur interne.' }, { status: 500 })
        }
      },
    },

    // ── ✅ NOUVEAU ENDPOINT : SAUVEGARDER L'ANALYSE ──
    {
      path: '/save-analysis',
      method: 'post',
      handler: async (req) => {
        try {
          const body = await (req as Request).json()
          const { userId, sessionId, conversation, analysisData } = body

          if (!userId || !analysisData) {
            return Response.json({ error: 'userId et analysisData requis.' }, { status: 400 })
          }

          const analysis = typeof analysisData === 'string' ? JSON.parse(analysisData) : analysisData
          const traits = analysis.traits || []
          const summary = analysis.executive_summary || {}
          const recs = Array.isArray(analysis.recommendations) ? analysis.recommendations : []

          // Générer une référence unique
          const now = new Date()
          const ref = `BIG5-${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${Date.now().toString(36).toUpperCase()}`

          const doc = await req.payload.create({
            collection: 'analyse-personnalite',
            data: {
              reference: analysis.reference || ref,
              user: userId,
              date: now.toISOString(),
              confidenceLevel: analysis.confidence_level === 'élevé' ? 'eleve'
                : analysis.confidence_level === 'modéré' ? 'modere' : 'moyen',
              sessionId: sessionId || '',

              // Conversation complète (avec émotions)
              conversation: Array.isArray(conversation)
                ? conversation.map((msg: any) => ({
                    role: msg.role || 'human',
                    message: msg.text || msg.message || '',
                    time: msg.time || msg.t || '',
                    emotion: msg.emotion || null,
                    emotionScore: msg.emotionScore ? Number(msg.emotionScore) : null,
                    source: msg.source || 'text',
                  }))
                : [],

              // Traits Big Five (avec confiance par trait)
              traits: traits.map((t: any) => ({
                name: t.name,
                score: Math.max(1, Math.min(10, Number(t.score || 5))),
                analysis: t.analysis || '',
                interpretation: t.interpretation || '',
                confidence: t.confidence || 'moyen',
                confidenceReason: t.confidence_reason || '',
                observedIndicators: Array.isArray(t.observed_indicators)
                  ? t.observed_indicators.map((ind: string) => ({ indicator: ind }))
                  : [],
              })),

              // Profil émotionnel
              emotionalProfile: {
                dominantEmotion: analysis.emotional_profile?.dominant_emotion || '',
                emotionalStability: Number(analysis.emotional_profile?.emotional_stability || 5),
                emotionalSummary: analysis.emotional_profile?.emotional_summary || '',
              },

              // Résumé
              overview: summary.overview || '',
              dominantStrengths: summary.dominant_strengths || '',
              watchPoints: summary.watch_points || '',
              relationalStyle: summary.relational_style || '',

              // Recommandations
              recommendations: recs.map((r: string) => ({ text: r })),

              // Conclusion
              conclusion: analysis.conclusion || '',
            },
          })

          console.log('✅ [Payload] Analyse sauvegardée — ID:', doc.id, '| Réf:', doc.reference)

          // ── ✅ ENVOYER EMAIL À L'ÉTUDIANT ──
          try {
            const user = await req.payload.findByID({ collection: 'users', id: userId })
            if (user && user.email) {
              await sendAnalysisEmail(user, analysis, doc.reference)
              console.log('📧 [Payload] Email envoyé à:', user.email)
            }
          } catch (emailErr) {
            console.warn('📧 [Payload] Erreur email (non bloquante):', emailErr)
          }

          return Response.json({
            success: true,
            id: doc.id,
            reference: doc.reference,
          })

        } catch (error) {
          console.error('❌ [Payload] Erreur sauvegarde analyse:', error)
          return Response.json({ error: 'Erreur lors de la sauvegarde.' }, { status: 500 })
        }
      },
    },

    // ── ✅ ENDPOINT : RÉCUPÉRER LES ANALYSES D'UN ÉTUDIANT ──
    {
      path: '/my-analyses',
      method: 'get',
      handler: async (req) => {
        try {
          const url = new URL(req.url || '', 'http://localhost')
          const userId = url.searchParams.get('userId')

          if (!userId) {
            return Response.json({ error: 'userId requis.' }, { status: 400 })
          }

          const results = await req.payload.find({
            collection: 'analyse-personnalite',
            where: { user: { equals: userId } },
            sort: '-date',
            limit: 20,
          })

          return Response.json({
            analyses: results.docs,
            total: results.totalDocs,
          })

        } catch (error) {
          console.error('❌ [Payload] Erreur récupération analyses:', error)
          return Response.json({ error: 'Erreur serveur.' }, { status: 500 })
        }
      },
    },
  ],

  collections: [Users, Media, AnalysePersonnalite],
  editor: lexicalEditor(),
  secret: process.env.PAYLOAD_SECRET || '',
  typescript: {
    outputFile: path.resolve(dirname, 'payload-types.ts'),
  },
  db: sqliteAdapter({
    client: {
      url: process.env.DATABASE_URL || 'file:./payload.db',
    },
  }),
  sharp,
  plugins: [],
})

// ══════════════════════════════════════════════
// ✅ EXTRACTION ROBUSTE DE analysisData
// ══════════════════════════════════════════════
function extractAnalysisData(n8nData: any): any {
  // Cas 1 : analysisData est déjà un objet valide
  if (n8nData.analysisData && typeof n8nData.analysisData === 'object' && n8nData.analysisData.traits) {
    return n8nData.analysisData
  }

  // Cas 2 : analysisData est une string JSON
  if (n8nData.analysisData && typeof n8nData.analysisData === 'string') {
    try {
      const cleaned = n8nData.analysisData
        .replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim()
      const first = cleaned.indexOf('{')
      const last = cleaned.lastIndexOf('}')
      if (first !== -1 && last > first) {
        const parsed = JSON.parse(cleaned.substring(first, last + 1))
        if (parsed && parsed.traits) return parsed
      }
    } catch (e) {}
  }

  // Cas 3 : clé alternative
  for (const key of ['analysis', 'report', 'result', 'data', 'bigfive']) {
    const val = n8nData[key]
    if (val && typeof val === 'object' && val.traits) return val
    if (val && typeof val === 'string') {
      try { const p = JSON.parse(val); if (p && p.traits) return p } catch (_) {}
    }
  }

  // Cas 4 : traits à la racine
  if (n8nData.traits && Array.isArray(n8nData.traits)) return n8nData

  return null
}

// ══════════════════════════════════════════════
// ✅ ENVOI EMAIL À L'ÉTUDIANT
// ══════════════════════════════════════════════
async function sendAnalysisEmail(user: any, analysis: any, reference: string) {
  const nodemailer = (await import('nodemailer')).default
  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: process.env.GMAIL_USER,
      pass: process.env.GMAIL_APP_PASSWORD,
    },
  })

  const traits = analysis.traits || []
  const summary = analysis.executive_summary || {}
  const recs = Array.isArray(analysis.recommendations) ? analysis.recommendations : []
  const emo = analysis.emotional_profile || {}
  const userName = user.name || user.email.split('@')[0]

  const colors: Record<string, string> = {
    'Ouverture': '#6d5efc',
    'Conscienciosité': '#2563eb',
    'Extraversion': '#ea580c',
    'Agréabilité': '#059669',
    'Neuroticisme': '#dc2626',
  }

  const confidenceLabels: Record<string, string> = {
    'eleve': '🟢 Élevé',
    'moyen': '🟡 Moyen',
    'faible': '🔴 Faible',
  }

  const traitsHtml = traits.map((t: any) => {
    const score = Math.max(1, Math.min(10, Number(t.score || 5)))
    const color = colors[t.name] || '#6d5efc'
    const conf = confidenceLabels[t.confidence] || '🟡 Moyen'
    return `
      <tr>
        <td style="padding:10px 12px;font-weight:600;color:#1e1840;font-size:14px;">${t.name}</td>
        <td style="padding:10px 12px;width:200px;">
          <div style="background:#ede9ff;border-radius:99px;height:8px;overflow:hidden;">
            <div style="height:100%;width:${score * 10}%;background:${color};border-radius:99px;"></div>
          </div>
        </td>
        <td style="padding:10px 12px;font-weight:700;color:${color};font-size:14px;text-align:center;">${score}/10</td>
        <td style="padding:10px 12px;font-size:12px;color:#7068a0;text-align:center;">${conf}</td>
      </tr>
      <tr>
        <td colspan="4" style="padding:0 12px 12px;font-size:12px;color:#7068a0;line-height:1.5;border-bottom:1px solid #f3f1fb;">
          ${t.analysis || ''}
          ${t.confidence_reason ? `<br/><em style="color:#aba4cc;">📊 ${t.confidence_reason}</em>` : ''}
        </td>
      </tr>`
  }).join('')

  const recsHtml = recs.map((r: string) =>
    `<div style="background:#f7f5ff;border-left:3px solid #9d82e8;border-radius:0 8px 8px 0;padding:10px 14px;margin:6px 0;font-size:13px;color:#5c3da4;">→ ${r}</div>`
  ).join('')

  const htmlEmail = `
<!DOCTYPE html>
<html lang="fr">
<head><meta charset="UTF-8"/></head>
<body style="margin:0;padding:0;background:#f9f8fe;font-family:'Segoe UI',Arial,sans-serif;">
  <div style="max-width:600px;margin:0 auto;padding:20px;">

    <!-- HEADER -->
    <div style="background:linear-gradient(145deg,#7251bb,#9d82e8);border-radius:16px 16px 0 0;padding:28px 30px;text-align:center;">
      <h1 style="margin:0;color:white;font-size:22px;font-weight:600;">EntretienAI</h1>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.8);font-size:13px;">Analyse de personnalité Big Five (OCEAN)</p>
    </div>

    <!-- BODY -->
    <div style="background:white;padding:28px 30px;border:1px solid #ede9ff;border-top:none;">

      <p style="font-size:15px;color:#1e1840;line-height:1.6;margin:0 0 20px;">
        Bonjour <strong>${userName}</strong>,<br/><br/>
        Votre entretien de personnalité est terminé. Voici un résumé de votre analyse Big Five.
      </p>

      <div style="background:#f7f5ff;border-radius:10px;padding:14px 16px;margin-bottom:20px;">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.1em;color:#9d82e8;margin-bottom:4px;">Référence</div>
        <div style="font-size:14px;font-weight:600;color:#1e1840;">${reference}</div>
      </div>

      <!-- TRAITS -->
      <h2 style="font-size:16px;color:#7251bb;margin:20px 0 12px;border-left:4px solid #9d82e8;padding-left:10px;">Scores Big Five</h2>
      <table style="width:100%;border-collapse:collapse;">
        <thead>
          <tr style="background:#f9f8fe;">
            <th style="padding:8px 12px;text-align:left;font-size:11px;color:#7068a0;text-transform:uppercase;">Trait</th>
            <th style="padding:8px 12px;font-size:11px;color:#7068a0;text-transform:uppercase;">Score</th>
            <th style="padding:8px 12px;font-size:11px;color:#7068a0;text-transform:uppercase;">Note</th>
            <th style="padding:8px 12px;font-size:11px;color:#7068a0;text-transform:uppercase;">Fiabilité</th>
          </tr>
        </thead>
        <tbody>${traitsHtml}</tbody>
      </table>

      <!-- PROFIL ÉMOTIONNEL -->
      ${emo.dominant_emotion ? `
      <h2 style="font-size:16px;color:#7251bb;margin:24px 0 12px;border-left:4px solid #059669;padding-left:10px;">Profil émotionnel</h2>
      <div style="background:#f0fdf4;border:1px solid #b8e8ce;border-radius:10px;padding:14px 16px;">
        <p style="margin:0;font-size:14px;color:#1e1840;"><strong>Émotion dominante :</strong> ${emo.dominant_emotion}</p>
        <p style="margin:4px 0 0;font-size:13px;color:#3e3568;">Stabilité émotionnelle : ${emo.emotional_stability || '?'}/10</p>
        ${emo.emotional_summary ? `<p style="margin:8px 0 0;font-size:12px;color:#7068a0;line-height:1.5;">${emo.emotional_summary}</p>` : ''}
      </div>` : ''}

      <!-- RÉSUMÉ -->
      ${summary.overview ? `
      <h2 style="font-size:16px;color:#7251bb;margin:24px 0 12px;border-left:4px solid #9d82e8;padding-left:10px;">Résumé</h2>
      <p style="font-size:13px;color:#3e3568;line-height:1.65;background:#f7f5ff;border-radius:10px;padding:14px 16px;">${summary.overview}</p>` : ''}

      <!-- RECOMMANDATIONS -->
      ${recs.length > 0 ? `
      <h2 style="font-size:16px;color:#7251bb;margin:24px 0 12px;border-left:4px solid #9d82e8;padding-left:10px;">Recommandations</h2>
      ${recsHtml}` : ''}

      <!-- CONCLUSION -->
      ${analysis.conclusion ? `
      <div style="background:#f7f5ff;border-left:4px solid #7251bb;border-radius:0 10px 10px 0;padding:14px 16px;margin-top:20px;">
        <p style="margin:0;font-size:13px;color:#5c3da4;line-height:1.6;font-weight:500;">${analysis.conclusion}</p>
      </div>` : ''}

      <!-- CTA -->
      <div style="text-align:center;margin:28px 0 10px;">
        <p style="font-size:13px;color:#7068a0;margin:0 0 12px;">
          Si vous souhaitez obtenir votre rapport complet en PDF,<br/>vous pouvez le demander directement sur la plateforme.
        </p>
        <a href="http://localhost:3000/entretien-ai-final.html" style="display:inline-block;background:linear-gradient(145deg,#7251bb,#9d82e8);color:white;padding:12px 28px;border-radius:10px;font-size:14px;font-weight:600;text-decoration:none;">
          Accéder à la plateforme
        </a>
      </div>
    </div>

    <!-- FOOTER -->
    <div style="background:#f3f1fb;border-radius:0 0 16px 16px;padding:16px 30px;text-align:center;border:1px solid #ede9ff;border-top:none;">
      <p style="margin:0;font-size:11px;color:#aba4cc;line-height:1.6;">
        Ce rapport est une évaluation IA basée sur le modèle Big Five (OCEAN).<br/>
        Il ne constitue pas un diagnostic clinique. · EntretienAI © ${new Date().getFullYear()}
      </p>
    </div>
  </div>
</body>
</html>`

  await transporter.sendMail({
    from: `"EntretienAI" <${process.env.GMAIL_USER}>`,
    to: user.email,
    subject: `🎯 Votre analyse de personnalité Big Five — ${reference}`,
    html: htmlEmail,
  })
}