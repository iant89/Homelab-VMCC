export const MAX_DISCOVERY_IMPORT = 50;

export type ImportPreview = {
  resourceId: number;
  name: string;
  outcome: 'ready' | 'already_managed' | 'ineligible';
  serviceId?: string;
};

export type ImportResult = {
  resourceId: number;
  name: string;
  outcome: 'imported' | 'already_managed' | 'ineligible' | 'failed';
  serviceId?: string;
};
