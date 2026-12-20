/**
 * What the FIFA templates offer before any FIFA import, as a delivery's coded
 * timelines give it.
 */

/** A qualifier group and its values. */
export interface QualifierGroupValues {
  group: string | null
  values: string[]
}

/** The event rows of FIFA's coded timelines, without team code. */
export const FIFA_EVENT_TYPES = [
  'ASSIST',
  'ATTEMPT AT GOAL',
  'BALL PROGRESSION',
  'CORNER',
  'CROSS',
  'FOUL AGAINST',
  'FOUL FOR',
  'FREE KICK',
  'GOAL',
  'GOAL KICK',
  'KICK OFF',
  'LONG BALL',
  'OFFSIDE',
  'THROW IN',
]

/**
 * The event groups whose values name a player: a template holds the match's
 * players in them, from the project's dataset.
 */
export const FIFA_PLAYER_GROUPS = [
  'ASSIST - PLAYER',
  'ATTEMPT AT GOAL - ASSIST PLAYER',
  'ATTEMPT AT GOAL - PLAYER',
  'GOALSCORER',
]

/**
 * The players' label groups only a goalkeeper's rows hold: a template shows
 * them for the goalkeepers.
 */
export const FIFA_GOALKEEPER_GROUPS = [
  'DEFENSIVE LINE SUPPORT - INTERVENTION',
  'GK - INTERVENTION OUTCOME',
  'GK IN POSSESSION - ACTION',
  'GK OUT OF POSSESSION ACTION - TYPE',
  'GOAL PREVENTION - INTERVENTION',
]

/**
 * FIFA's qualifiers: each phase's groups, each event type's groups, and the
 * groups of the player rows' labels. The groups naming a player hold no
 * values: a template fills them with the match's players.
 */
export const FIFA_QUALIFIERS: {
  phase: Record<string, QualifierGroupValues[]>
  event: Record<string, QualifierGroupValues[]>
  player: QualifierGroupValues[]
} = {
  phase: {
    'BUILD UP': [
      {
        group: 'BUILD UP - LOCATION',
        values: ['Final Third', 'Mid Third', 'Own Third'],
      },
      { group: 'OPPOSED - TYPE', values: ['Opposed', 'Unopposed'] },
    ],
    'FINAL THIRD': [
      { group: 'DISTRIBUTION - TYPE', values: ['Attempt at Goal'] },
    ],
    'COUNTER ATTACK': [
      {
        group: 'COUNTERATTACK - FROM',
        values: [
          'Build Up low opposed',
          'Build Up mid opposed',
          'Counterattack',
          'Final Third,Set Piece Throw in',
          'Progression',
        ],
      },
    ],
    PRESS: [{ group: 'PRESS - LOCATION', values: ['High', 'Low', 'Mid'] }],
    BLOCK: [{ group: 'BLOCK - LOCATION', values: ['High', 'Low', 'Mid'] }],
  },
  event: {
    ASSIST: [
      { group: 'ASSIST - PLAYER', values: [] },
      { group: 'ASSIST - RECEIVED FROM', values: ['Loose Ball', 'Pass'] },
    ],
    'ATTEMPT AT GOAL': [
      { group: 'ATTEMPT AT GOAL - ASSIST PLAYER', values: [] },
      {
        group: 'ATTEMPT AT GOAL - ASSIST RECEIVED FROM',
        values: ['Freekick', 'Loose Ball', 'Pass'],
      },
      { group: 'ATTEMPT AT GOAL - PLAYER', values: [] },
      {
        group: 'ATTEMPT AT GOAL - RECEIVED FROM',
        values: ['Freekick', 'Loose Ball', 'Pass', 'Rebound'],
      },
    ],
    'BALL PROGRESSION': [
      {
        group: 'BALL PROGRESSION - PRESSURE',
        values: ['Direct Pressure', 'Indirect Pressure', 'No Pressure'],
      },
      {
        group: 'BALL PROGRESSION - STYLE',
        values: [
          'Step in Opposed',
          'Step in Unopposed',
          'Take On 1v1',
          'Take On 1v2',
        ],
      },
      { group: 'DISTRIBUTION - TYPE', values: ['Ball Progression'] },
    ],
    CROSS: [
      {
        group: 'CROSS - COMPLETION',
        values: ['Possession Complete', 'Possession Incomplete'],
      },
    ],
    'FREE KICK': [
      { group: 'ATTEMPT AT GOAL - OUTCOME', values: ['Incomplete'] },
      { group: 'SET PLAY - TYPE', values: ['Freekick'] },
    ],
    GOAL: [
      { group: 'ASSIST - PLAYER', values: [] },
      { group: 'ASSIST - RECEIVED FROM', values: ['Loose Ball', 'Pass'] },
      { group: 'GOALSCORER', values: [] },
      { group: 'GOALSCORER - RECEIVED FROM', values: ['Pass', 'Rebound'] },
    ],
    'GOAL KICK': [{ group: 'GOAL KICK – TYPE', values: ['Around', 'Onto'] }],
    'KICK OFF': [{ group: 'GAME TIME', values: ['First Half', 'Second Half'] }],
    'THROW IN': [
      {
        group: 'THROW IN - COMPLETION',
        values: ['Possession Complete', 'Possession Incomplete'],
      },
    ],
  },
  player: [
    {
      group: 'BALL PROGRESSION - TAKE ON OPPOSITION TOUCH',
      values: ['Opposition Touch'],
    },
    {
      group: 'DEFENSIVE EVENT - TYPE',
      values: [
        'Clearance',
        'Defensive Event',
        'Interception',
        'Tackle',
        'Take On Against',
      ],
    },
    {
      group: 'DEFENSIVE LINE SUPPORT - INTERVENTION',
      values: ['Block', 'Gathered'],
    },
    {
      group: 'DEFENSIVE PRESSURE EVENT - TYPE',
      values: ['Pressing', 'Pushing on'],
    },
    {
      group: 'DISTRIBUTION - TYPE',
      values: [
        'Attempt at Goal',
        'Ball Progression',
        'Cross',
        'No Event',
        'Pass',
      ],
    },
    {
      group: 'GK - INTERVENTION OUTCOME',
      values: ['Complete', 'GK In Possession', 'Incomplete'],
    },
    {
      group: 'GK IN POSSESSION - ACTION',
      values: ['Kick from Hands', 'Throw'],
    },
    {
      group: 'GK OUT OF POSSESSION ACTION - TYPE',
      values: [
        'Active Engagement',
        'Defensive Line Support',
        'Goal Prevention',
      ],
    },
    {
      group: 'GOAL PREVENTION - INTERVENTION',
      values: [
        'No Save Attempt',
        'Save and Deflect',
        'Save and Retain',
        'Save Attempt',
      ],
    },
    { group: 'LINE BREAK - OUTCOME', values: ['Line Break', 'No Line Break'] },
    { group: 'OFFERING TO RECEIVE - YES NO', values: ['No Offer', 'Offer'] },
    {
      group: 'POSSESSION - OUTCOME',
      values: [
        'Goal',
        'Goal Conceded',
        'No Contact',
        'Opposition Retained',
        'Opposition Threat',
        'Possession Complete',
        'Possession Incomplete',
        'Possession Interrupted',
        'Possession Lost',
        'Possession Out of Play Interrupted',
        'Possession Out of Play Lost',
        'Possession Out of Play Won',
        'Possession Retained',
        'Possession Won',
        'Teammate Defensive Event',
      ],
    },
    {
      group: 'POSSESSION CONTEST - TYPE',
      values: ['Aerial Duel', 'Duel', 'Physical Duel'],
    },
    {
      group: 'RECEIVING POSSESSION - ACTION',
      values: [
        'Clearance',
        'Collected',
        'Corner',
        'Drop Ball',
        'Freekick',
        'GK Throw',
        'Goalkick',
        'Interception',
        'Kick Off',
        'Loose Ball',
        'Pass',
        'Possession Contest',
        'Rebound',
        'Start / Restart',
        'Tackle',
        'Throw in',
        'Unintentional Touch',
      ],
    },
    { group: 'SET PLAY - TYPE', values: ['Corner', 'Freekick', 'Throw in'] },
    { group: 'SUBSTITUTION', values: ['Substitution Off', 'Substitution On'] },
    {
      group: 'UNINTENTIONAL TOUCH POSSESSION - OUTCOME',
      values: ['Opp Team', 'Out of Play', 'Own Team'],
    },
  ],
}
