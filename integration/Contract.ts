import type { ApoloLiveSyncApi as Server } from '../../apolo-live-sync/src/api.ts';
import type { ApoloLiveSyncApi as Client } from '../src/sync/ApoloLiveSyncApi.ts';
type Compatible<A extends B, B> = A;
export type BothDirections = [Compatible<Server, Client>, Compatible<Client, Server>];
