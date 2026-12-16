export const inputFile = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR4nGMQ6bnzHx9mGBkKAH6nnsGh9BRjAAAAAElFTkSuQmCC', 'base64');
export const outputFile = Buffer.alloc(1_200_000);
for (let index = 0; index < outputFile.length; index++) outputFile[index] = index % 251;
