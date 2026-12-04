import { expect } from 'chai';
import { parseHandshakeQuery } from '../../../../src/probe/schema/handshake-schema.js';
import { ProbeError } from '../../../../src/lib/probe-error.js';

const expectProbeError = (query: Record<string, unknown>, fieldName: string) => {
	expect(() => parseHandshakeQuery(query)).to.throw(ProbeError, new RegExp(fieldName));
};

describe('parseHandshakeQuery', () => {
	const validQuery = {
		version: '0.52.0',
		nodeVersion: 'v18.17.0',
		totalMemory: '1000000000',
		totalDiskSize: '2000',
		availableDiskSpace: '1000',
		uuid: '11111111-1111-4111-8111-111111111111',
		isHardware: 'undefined',
		hardwareDevice: 'undefined',
		hardwareDeviceFirmware: 'undefined',
		adoptionToken: 'undefined',
	};

	it('parses a valid handshake into a typed object with defaults', () => {
		const result = parseHandshakeQuery({ ...validQuery });

		expect(result).to.deep.equal({
			version: '0.52.0',
			nodeVersion: 'v18.17.0',
			imageNodeVersion: null,
			debianVersion: null,
			arch: null,
			totalMemory: 1000000000,
			totalDiskSize: 2000,
			availableDiskSpace: 1000,
			uuid: '11111111-1111-4111-8111-111111111111',
			isHardware: false,
			hardwareDevice: null,
			hardwareDeviceFirmware: null,
			adoptionToken: null,
		});
	});

	it('rejects required fields sent as literal "undefined"', () => {
		expectProbeError({ ...validQuery, uuid: 'undefined' }, 'uuid');
	});

	describe('version', () => {
		it('rejects an out-of-range version', () => {
			expect(() => parseHandshakeQuery({ ...validQuery, version: '0.51.9' })).to.throw(ProbeError, 'invalid probe version (0.51.9)');
		});

		it('rejects a missing version', () => {
			const { version: _unused, ...rest } = validQuery;
			expectProbeError(rest, 'version');
		});
	});

	describe('nodeVersion', () => {
		it('accepts v-prefixed semver', () => {
			expect(parseHandshakeQuery({ ...validQuery, nodeVersion: 'v20.10.0' }).nodeVersion).to.equal('v20.10.0');
		});

		it('rejects bare semver without v prefix', () => {
			expectProbeError({ ...validQuery, nodeVersion: '18.17.0' }, 'nodeVersion');
		});

		it('rejects invalid semver', () => {
			expectProbeError({ ...validQuery, nodeVersion: 'vNOPE' }, 'nodeVersion');
		});

		it('rejects missing nodeVersion', () => {
			const { nodeVersion: _unused, ...rest } = validQuery;
			expectProbeError(rest, 'nodeVersion');
		});
	});

	describe('uuid', () => {
		it('rejects literal "undefined"', () => {
			expectProbeError({ ...validQuery, uuid: 'undefined' }, 'uuid');
		});

		it('rejects missing uuid', () => {
			const { uuid: _unused, ...rest } = validQuery;
			expectProbeError(rest, 'uuid');
		});

		it('rejects malformed uuid', () => {
			expectProbeError({ ...validQuery, uuid: '1-1-1-1-1' }, 'uuid');
		});

		it('rejects non-canonical uuid notations', () => {
			for (const uuid of [ 'AAAAAAAA-1111-4111-8111-111111111111', '{11111111-1111-4111-8111-111111111111}', '11111111:1111:4111:8111:111111111111', '11111111111141118111111111111111' ]) {
				expectProbeError({ ...validQuery, uuid }, 'uuid');
			}
		});
	});

	describe('isHardware', () => {
		it('coerces "true"', () => {
			expect(parseHandshakeQuery({ ...validQuery, isHardware: 'true' }).isHardware).to.equal(true);
		});

		it('coerces "1"', () => {
			expect(parseHandshakeQuery({ ...validQuery, isHardware: '1' }).isHardware).to.equal(true);
		});

		it('coerces "0"', () => {
			expect(parseHandshakeQuery({ ...validQuery, isHardware: '0' }).isHardware).to.equal(false);
		});

		it('defaults to false when the key is omitted', () => {
			const { isHardware: _unused, ...rest } = validQuery;
			expect(parseHandshakeQuery(rest).isHardware).to.equal(false);
		});
	});

	describe('hardwareDevice', () => {
		it('accepts v\\d+', () => {
			expect(parseHandshakeQuery({ ...validQuery, hardwareDevice: 'v1' }).hardwareDevice).to.equal('v1');
		});

		it('defaults to null when empty', () => {
			expect(parseHandshakeQuery({ ...validQuery, hardwareDevice: '' }).hardwareDevice).to.equal(null);
		});

		it('defaults to null when the key is omitted', () => {
			const { hardwareDevice: _unused, ...rest } = validQuery;
			expect(parseHandshakeQuery(rest).hardwareDevice).to.equal(null);
		});

		it('rejects v with no digits', () => {
			expectProbeError({ ...validQuery, hardwareDevice: 'v' }, 'hardwareDevice');
		});

		it('rejects values with two components', () => {
			expectProbeError({ ...validQuery, hardwareDevice: 'v1.0' }, 'hardwareDevice');
		});
	});

	describe('hardwareDeviceFirmware', () => {
		it('accepts v\\d+\\.\\d+', () => {
			expect(parseHandshakeQuery({ ...validQuery, hardwareDeviceFirmware: 'v2.4' }).hardwareDeviceFirmware).to.equal('v2.4');
		});

		it('defaults to null when empty', () => {
			expect(parseHandshakeQuery({ ...validQuery, hardwareDeviceFirmware: '' }).hardwareDeviceFirmware).to.equal(null);
		});

		it('defaults to null when the key is omitted', () => {
			const { hardwareDeviceFirmware: _unused, ...rest } = validQuery;
			expect(parseHandshakeQuery(rest).hardwareDeviceFirmware).to.equal(null);
		});

		it('rejects values without a minor', () => {
			expectProbeError({ ...validQuery, hardwareDeviceFirmware: 'v2' }, 'hardwareDeviceFirmware');
		});

		it('rejects values with three components', () => {
			expectProbeError({ ...validQuery, hardwareDeviceFirmware: 'v2.4.1' }, 'hardwareDeviceFirmware');
		});
	});

	describe('adoptionToken', () => {
		it('passes valid tokens through', () => {
			expect(parseHandshakeQuery({ ...validQuery, adoptionToken: 'abc123' }).adoptionToken).to.equal('abc123');
		});

		it('defaults to null when empty', () => {
			expect(parseHandshakeQuery({ ...validQuery, adoptionToken: '' }).adoptionToken).to.equal(null);
		});

		it('defaults to null when the key is omitted', () => {
			const { adoptionToken: _unused, ...rest } = validQuery;
			expect(parseHandshakeQuery(rest).adoptionToken).to.equal(null);
		});
	});

	describe('imageNodeVersion, debianVersion and arch', () => {
		it('passes valid values through', () => {
			const result = parseHandshakeQuery({ ...validQuery, imageNodeVersion: 'v22.23.4', debianVersion: '12.15', arch: 'arm64' });
			expect(result.imageNodeVersion).to.equal('v22.23.4');
			expect(result.debianVersion).to.equal('12.15');
			expect(result.arch).to.equal('arm64');
		});

		it('defaults to null when sent as literal "undefined"', () => {
			const result = parseHandshakeQuery({ ...validQuery, imageNodeVersion: 'undefined', debianVersion: 'undefined', arch: 'undefined' });
			expect(result.imageNodeVersion).to.equal(null);
			expect(result.debianVersion).to.equal(null);
			expect(result.arch).to.equal(null);
		});

		it('falls back to null instead of rejecting invalid values', () => {
			const result = parseHandshakeQuery({ ...validQuery, imageNodeVersion: 'lts', debianVersion: 'trixie/sid', arch: [ 'x64', 'arm' ] });
			expect(result.imageNodeVersion).to.equal(null);
			expect(result.debianVersion).to.equal(null);
			expect(result.arch).to.equal(null);
		});
	});

	describe('numeric fields', () => {
		it('coerces string numbers to numbers', () => {
			const result = parseHandshakeQuery({ ...validQuery, totalMemory: '500', totalDiskSize: '300', availableDiskSpace: '100' });
			expect(result.totalMemory).to.equal(500);
			expect(result.totalDiskSize).to.equal(300);
			expect(result.availableDiskSpace).to.equal(100);
		});

		it('rejects non-numeric totalMemory', () => {
			expectProbeError({ ...validQuery, totalMemory: 'abc' }, 'totalMemory');
		});

		it('rejects missing totalMemory', () => {
			const { totalMemory: _unused, ...rest } = validQuery;
			expectProbeError(rest, 'totalMemory');
		});

		it('accepts 0 for each numeric field', () => {
			const result = parseHandshakeQuery({ ...validQuery, totalMemory: '0', totalDiskSize: '0', availableDiskSpace: '0' });
			expect(result.totalMemory).to.equal(0);
			expect(result.totalDiskSize).to.equal(0);
			expect(result.availableDiskSpace).to.equal(0);
		});

		it('rejects negative totalMemory', () => {
			expectProbeError({ ...validQuery, totalMemory: '-1' }, 'totalMemory');
		});

		it('rejects negative totalDiskSize', () => {
			expectProbeError({ ...validQuery, totalDiskSize: '-1' }, 'totalDiskSize');
		});

		it('rejects negative availableDiskSpace', () => {
			expectProbeError({ ...validQuery, availableDiskSpace: '-1' }, 'availableDiskSpace');
		});

		it('rejects non-integer totalMemory', () => {
			expectProbeError({ ...validQuery, totalMemory: '1.5' }, 'totalMemory');
		});
	});
});
