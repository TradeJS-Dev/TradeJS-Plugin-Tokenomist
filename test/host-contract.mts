import type { DataInput, DataProviderPlugin } from '@tradejs/types';
import * as plugin from '@tradejs/plugin-tokenomist';

plugin satisfies DataProviderPlugin;
plugin.observeInputs satisfies readonly DataInput[];
