export { inputFile } from './file-fixtures.mjs';
export const outputFile = Buffer.alloc(128 * 1024);
for (let index = 0; index < outputFile.length; index++) outputFile[index] = index % 251;
