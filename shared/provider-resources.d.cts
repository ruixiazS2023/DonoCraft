export const providerResources: Readonly<Record<string, Readonly<{ website: string; keyGuide: string; note: string; regions?: string }>>>;
export function providerResourceUrl(providerId: string, resource: 'website' | 'keyGuide' | 'regions'): string;
