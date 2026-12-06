// Test wrapper retains its exact target; runtime uses the shared release gate.
import {createPlatformAuthenticatedHandler as create} from '../../functions/e2-assisted-intake-cleanup/platform-auth.mjs';
export const createPlatformAuthenticatedHandler=options=>create({...options,expectedProjectRef:'ewtcepvcnmiyzzunaaxv'});
