/**
 * Working drafts of the agreements sign-up links to, shown in dialogs until
 * the pages on kyumi.ai are live. Counsel owns the final wording; replace the
 * text here (or point the dialogs at the live pages) when it lands.
 */
export type LegalDocumentKey = 'terms' | 'privacy' | 'subprocessors' | 'dpa' | 'nda'

export interface LegalDocument {
  title: string
  /** The shorter name the sign-up footer uses. */
  short: string
  sections: readonly { heading: string; body: readonly string[] }[]
}

export const LEGAL_DOCUMENTS: Record<LegalDocumentKey, LegalDocument> = {
  terms: {
    title: 'Terms of Service',
    short: 'Terms',
    sections: [
      {
        heading: '1. Agreement',
        body: [
          'These terms govern your use of Kyumi, a document collaboration service provided by Kyumi Inc. ("Kyumi"). By creating an account you agree to them on behalf of yourself and, if you sign up for an organization, on behalf of that organization.',
        ],
      },
      {
        heading: '2. Your account',
        body: [
          'Give us accurate information and keep your sign-in secure. You are responsible for activity under your account and for the people you invite to your projects.',
        ],
      },
      {
        heading: '3. Your content',
        body: [
          'You keep ownership of the files, comments and other content you upload. You give Kyumi the limited right to host, process and display that content so the service can work for you and the people you share it with.',
          'You confirm you have the right to upload what you upload, and that doing so does not breach any law or a third party\'s rights, including export control and sanctions laws.',
        ],
      },
      {
        heading: '4. Acceptable use',
        body: [
          'Do not misuse the service, attempt to access data that is not yours, interfere with its operation, or use it to break the law.',
        ],
      },
      {
        heading: '5. Availability and liability',
        body: [
          'We work to keep Kyumi available but provide it "as is". To the extent the law allows, Kyumi is not liable for indirect or consequential losses, and its total liability is limited to the fees you paid in the twelve months before the claim.',
        ],
      },
      {
        heading: '6. Ending the agreement',
        body: [
          'You can stop using Kyumi at any time. We may suspend an account that breaches these terms. On request we delete your content as described in the Privacy Policy.',
        ],
      },
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    short: 'Privacy',
    sections: [
      {
        heading: '1. What we collect',
        body: [
          'Account details such as your email address and name, the files and comments you add, and basic usage and device information needed to run and secure the service.',
        ],
      },
      {
        heading: '2. How we use it',
        body: [
          'To create and secure your account, provide the service, send messages about your projects, improve Kyumi, and meet legal obligations. We send product updates only if you opted in, and you can opt out at any time.',
        ],
      },
      {
        heading: '3. Who we share it with',
        body: [
          'People you share projects with, and the service providers that help us run Kyumi (listed under Subprocessors). We do not sell your personal information.',
        ],
      },
      {
        heading: '4. Retention and your rights',
        body: [
          'We keep your information while your account is active and as needed afterwards for legal reasons. You can ask to access, correct or delete your personal information by contacting us.',
        ],
      },
      {
        heading: '5. Security',
        body: [
          'We use technical and organizational measures to protect your information, but no system is perfectly secure.',
        ],
      },
    ],
  },
  subprocessors: {
    title: 'Subprocessors',
    short: 'Subprocessors',
    sections: [
      {
        heading: 'Why this list exists',
        body: [
          'Kyumi uses third-party providers to process customer data on its behalf. Each is bound by written terms that protect that data.',
        ],
      },
      {
        heading: 'Current subprocessors',
        body: [
          'Supabase: database, authentication and file storage.',
          'Cloud hosting provider: application hosting and file processing.',
          'Email delivery provider: sign-in links and project notifications.',
          'Product analytics provider: usage events keyed by internal account and organization IDs.',
        ],
      },
      {
        heading: 'Changes',
        body: [
          'We update this list before adding or replacing a subprocessor. Customers with a signed DPA can object to a change within the notice period it sets.',
        ],
      },
    ],
  },
  dpa: {
    title: 'Data Processing Addendum',
    short: 'DPA',
    sections: [
      {
        heading: '1. Roles',
        body: [
          'For personal data in customer content, the customer is the controller and Kyumi is the processor.',
        ],
      },
      {
        heading: '2. Processing instructions',
        body: [
          'Kyumi processes that data only to provide the service and on the customer\'s documented instructions, and tells the customer if it believes an instruction breaks the law.',
        ],
      },
      {
        heading: '3. Confidentiality and security',
        body: [
          'People with access to the data are bound by confidentiality, and Kyumi keeps appropriate technical and organizational security measures in place.',
        ],
      },
      {
        heading: '4. Subprocessors',
        body: [
          'The customer authorizes the subprocessors listed on the Subprocessors page. Kyumi remains responsible for their work.',
        ],
      },
      {
        heading: '5. Incidents, assistance and deletion',
        body: [
          'Kyumi notifies the customer without undue delay after becoming aware of a personal data breach, helps with data subject requests, and deletes or returns the data when the agreement ends.',
        ],
      },
    ],
  },
  nda: {
    title: 'Mutual NDA',
    short: 'Mutual NDA',
    sections: [
      {
        heading: '1. Confidential information',
        body: [
          'Non-public information one party shares with the other through Kyumi, including drawings, models, specifications and project discussions, that is marked confidential or would reasonably be understood to be.',
        ],
      },
      {
        heading: '2. Obligations',
        body: [
          'Each party uses the other\'s confidential information only for the purpose it was shared, protects it with at least reasonable care, and shares it only with people who need it and are bound by similar duties.',
        ],
      },
      {
        heading: '3. Exclusions',
        body: [
          'Information that is public through no fault of the recipient, was already known to it, was independently developed, or was lawfully received from a third party.',
        ],
      },
      {
        heading: '4. Compelled disclosure',
        body: [
          'A party required by law to disclose confidential information gives the other prompt notice where allowed and discloses only what is required.',
        ],
      },
      {
        heading: '5. Term',
        body: [
          'These obligations last for as long as the parties use Kyumi together and for three years afterwards. Trade secrets stay protected for as long as they remain trade secrets.',
        ],
      },
    ],
  },
}

export const FOOTER_DOCUMENTS: readonly LegalDocumentKey[] = ['terms', 'privacy', 'subprocessors', 'dpa', 'nda']
