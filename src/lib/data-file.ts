import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import got from 'got';

export const downloadDataFile = async (url: string) => {
	const response = await got(url, {
		responseType: 'buffer',
		strictContentLength: true,
		timeout: { request: 60_000 },
		retry: { limit: 1 },
	});

	if (response.statusCode !== 200 || !response.body.length || response.headers['content-range']) {
		throw new Error(`Incomplete data file from ${url}`);
	}

	return Buffer.from(response.body.buffer, response.body.byteOffset, response.body.byteLength);
};

export const writeDataFile = async (filename: string, data: string | Buffer) => {
	const bytes = typeof data === 'string' ? Buffer.from(data) : data;

	try {
		if (bytes.equals(await readFile(filename))) {
			return false;
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
			throw error;
		}
	}

	const temporaryFile = `${filename}.${randomUUID()}.tmp`;

	try {
		await writeFile(temporaryFile, bytes, { flag: 'wx' });
		await rename(temporaryFile, filename);
		return true;
	} catch (error) {
		await rm(temporaryFile, { force: true });
		throw error;
	}
};
