import { hostname } from 'node:os';

export const INSTANCE_ID = process.env.INSTANCE_ID ?? hostname();
