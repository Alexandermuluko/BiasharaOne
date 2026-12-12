export interface EmailDeliveryMessage {
  to: string;
  subject: string;
  text: string;
}

export type EmailDeliveryOutcome = 'sent' | 'captured';

export interface EmailDeliveryProvider {
  send(message: EmailDeliveryMessage): Promise<EmailDeliveryOutcome>;
}

export class EmailDeliveryError extends Error {
  constructor(message = 'The email provider could not accept this message.') {
    super(message);
    this.name = 'EmailDeliveryError';
  }
}

export class CapturingEmailDeliveryProvider implements EmailDeliveryProvider {
  private readonly messages: EmailDeliveryMessage[] = [];

  async send(message: EmailDeliveryMessage): Promise<EmailDeliveryOutcome> {
    this.messages.push({ ...message });
    return 'captured';
  }

  getCapturedMessages(): readonly EmailDeliveryMessage[] {
    return this.messages.map(message => ({ ...message }));
  }
}

export class UnavailableEmailDeliveryProvider implements EmailDeliveryProvider {
  async send(_message: EmailDeliveryMessage): Promise<never> {
    throw new EmailDeliveryError('Email delivery is not configured. Configure an HTTPS email provider before sending identity messages.');
  }
}

export class HttpEmailDeliveryProvider implements EmailDeliveryProvider {
  constructor(
    private readonly endpoint: string,
    private readonly apiKey: string,
    private readonly from: string
  ) {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:') throw new Error('The production email provider URL must use HTTPS.');
  }

  async send(message: EmailDeliveryMessage): Promise<EmailDeliveryOutcome> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await fetch(this.endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ from: this.from, ...message }),
          signal: AbortSignal.timeout(8000)
        });
        if (response.ok) return 'sent';
        if (attempt < 2 && (response.status === 429 || response.status >= 500)) {
          await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)));
          continue;
        }
        throw new EmailDeliveryError();
      } catch (error) {
        if (error instanceof EmailDeliveryError) throw error;
        if (attempt === 2) throw new EmailDeliveryError();
        await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)));
      }
    }
    throw new EmailDeliveryError();
  }
}

export function createEmailDeliveryProvider(input: {
  nodeEnv: 'development' | 'test' | 'production';
  endpoint?: string;
  apiKey?: string;
  from?: string;
}): EmailDeliveryProvider {
  const configured = [input.endpoint, input.apiKey, input.from].filter(Boolean).length;
  if (configured !== 0 && configured !== 3) {
    throw new Error('Configure EMAIL_PROVIDER_URL, EMAIL_PROVIDER_API_KEY and EMAIL_FROM together.');
  }
  if (configured === 3) {
    if (input.nodeEnv === 'production' && new URL(input.endpoint as string).protocol !== 'https:') {
      throw new Error('The production email provider URL must use HTTPS.');
    }
    return new HttpEmailDeliveryProvider(input.endpoint as string, input.apiKey as string, input.from as string);
  }
  return input.nodeEnv === 'production'
    ? new UnavailableEmailDeliveryProvider()
    : new CapturingEmailDeliveryProvider();
}
