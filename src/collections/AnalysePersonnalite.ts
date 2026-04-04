import type { CollectionConfig } from 'payload'

export const AnalysePersonnalite: CollectionConfig = {
  slug: 'analyse-personnalite',
  labels: {
    singular: 'Analyse de Personnalité',
    plural: 'Analyses de Personnalité',
  },
  admin: {
    useAsTitle: 'reference',
    defaultColumns: ['reference', 'user', 'date', 'confidenceLevel'],
    group: 'Entretiens',
  },
  access: {
    // Chaque étudiant ne voit que ses propres analyses
    read: ({ req: { user } }) => {
      if (!user) return false
      // Les admins voient tout
      if (user.role === 'admin') return true
      // Les étudiants ne voient que leurs analyses
      return { user: { equals: user.id } }
    },
    create: () => true,
    update: ({ req: { user } }) => {
      if (!user) return false
      if (user.role === 'admin') return true
      return { user: { equals: user.id } }
    },
    delete: ({ req: { user } }) => {
      if (!user) return false
      return user.role === 'admin'
    },
  },
  fields: [
    // ── MÉTADONNÉES ──
    {
      name: 'reference',
      type: 'text',
      required: true,
      admin: { description: 'Référence unique (ex: BIG5-2026-0001)' },
    },
    {
      name: 'user',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      admin: { description: 'Étudiant concerné' },
    },
    {
      name: 'date',
      type: 'date',
      required: true,
      defaultValue: () => new Date().toISOString(),
      admin: { date: { pickerAppearance: 'dayAndTime' } },
    },
    {
      name: 'confidenceLevel',
      type: 'select',
      options: [
        { label: 'Élevé', value: 'eleve' },
        { label: 'Moyen', value: 'moyen' },
        { label: 'Modéré', value: 'modere' },
      ],
      defaultValue: 'moyen',
    },
    {
      name: 'sessionId',
      type: 'text',
      admin: { description: 'ID de session n8n' },
    },

    // ── CONVERSATION COMPLÈTE ──
    {
      name: 'conversation',
      type: 'array',
      label: 'Conversation',
      admin: { description: 'Historique complet de l\'entretien' },
      fields: [
        {
          name: 'role',
          type: 'select',
          required: true,
          options: [
            { label: 'Assistant IA', value: 'ai' },
            { label: 'Étudiant', value: 'human' },
          ],
        },
        {
          name: 'message',
          type: 'textarea',
          required: true,
        },
        {
          name: 'time',
          type: 'text',
          admin: { description: 'Heure du message (ex: 22:30)' },
        },
      ],
    },

    // ── TRAITS BIG FIVE ──
    {
      name: 'traits',
      type: 'array',
      label: 'Traits Big Five (OCEAN)',
      minRows: 5,
      maxRows: 5,
      admin: { description: 'Les 5 dimensions de personnalité' },
      fields: [
        {
          name: 'name',
          type: 'select',
          required: true,
          options: [
            { label: 'Ouverture', value: 'Ouverture' },
            { label: 'Conscienciosité', value: 'Conscienciosité' },
            { label: 'Extraversion', value: 'Extraversion' },
            { label: 'Agréabilité', value: 'Agréabilité' },
            { label: 'Neuroticisme', value: 'Neuroticisme' },
          ],
        },
        {
          name: 'score',
          type: 'number',
          required: true,
          min: 1,
          max: 10,
          admin: { description: 'Score de 1 à 10' },
        },
        {
          name: 'analysis',
          type: 'textarea',
          admin: { description: 'Analyse détaillée du trait' },
        },
        {
          name: 'interpretation',
          type: 'textarea',
          admin: { description: 'Interprétation clinique' },
        },
        {
          name: 'observedIndicators',
          type: 'array',
          label: 'Indicateurs observés',
          maxRows: 5,
          fields: [
            {
              name: 'indicator',
              type: 'text',
            },
          ],
        },
      ],
    },

    // ── RÉSUMÉ & SYNTHÈSE ──
    {
      name: 'overview',
      type: 'textarea',
      label: 'Vue d\'ensemble',
      admin: { description: 'Résumé exécutif de l\'analyse' },
    },
    {
      name: 'dominantStrengths',
      type: 'textarea',
      label: 'Forces dominantes',
    },
    {
      name: 'watchPoints',
      type: 'textarea',
      label: 'Points de vigilance',
    },
    {
      name: 'relationalStyle',
      type: 'textarea',
      label: 'Style relationnel',
    },

    // ── RECOMMANDATIONS ──
    {
      name: 'recommendations',
      type: 'array',
      label: 'Recommandations',
      maxRows: 5,
      fields: [
        {
          name: 'text',
          type: 'textarea',
          required: true,
        },
      ],
    },

    // ── CONCLUSION ──
    {
      name: 'conclusion',
      type: 'textarea',
      label: 'Conclusion générale',
    },
  ],
}