import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { PlayApiOptions, withPlayEdit } from './playPublisher';

/** Play image types, named as the Android Publisher API and the fastlane "supply" layout name them. */
export const SINGLE_IMAGES = ['icon', 'featureGraphic', 'tvBanner'] as const;
export const SCREENSHOTS = ['phoneScreenshots', 'sevenInchScreenshots', 'tenInchScreenshots', 'tvScreenshots', 'wearScreenshots'] as const;
export type ImageType = typeof SINGLE_IMAGES[number] | typeof SCREENSHOTS[number];

export interface ListingText { title?: string; shortDescription?: string; fullDescription?: string; video?: string }
export interface LocalListing { language: string; text: ListingText; images: Partial<Record<ImageType, string[]>> }
export interface ListingSyncResult { languages: string[]; textUpdates: number; imagesUploaded: number }

const LANGUAGE = /^[a-z]{2,3}(-[A-Z]{2}|-[0-9]{3})?$/;
const TEXT_FILES: [keyof ListingText, string, number][] = [
  ['title', 'title.txt', 30], ['shortDescription', 'short_description.txt', 80], ['fullDescription', 'full_description.txt', 4000], ['video', 'video.txt', 2048]
];
const IMAGE = /\.(png|jpe?g)$/i;
const MAX_SCREENSHOTS = 8, MAX_IMAGE_BYTES = 8 * 1024 * 1024;

async function text(file: string): Promise<string | undefined> {
  try { if ((await stat(file)).size > 65_536) return; const value = (await readFile(file, 'utf8')).trim(); return value || undefined; } catch { return; }
}
async function images(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  return entries.filter(entry => entry.isFile() && IMAGE.test(entry.name)).map(entry => join(folder, entry.name)).sort((a, b) => a.localeCompare(b));
}

/**
 * Store listing text and images from the fastlane "supply" layout:
 * fastlane/metadata/android/<language>/{title,short_description,full_description,video}.txt and
 * images/{icon,featureGraphic,tvBanner}.png plus images/<type>Screenshots/*.png. Only what exists is returned.
 */
export async function readRepositoryListing(projectRoot: string): Promise<LocalListing[]> {
  const base = join(projectRoot, 'fastlane', 'metadata', 'android');
  const languages = await readdir(base, { withFileTypes: true }).catch(() => []);
  const listings: LocalListing[] = [];
  for (const entry of languages) {
    if (!entry.isDirectory() || !LANGUAGE.test(entry.name)) continue;
    const folder = join(base, entry.name), imageFolder = join(folder, 'images');
    const listing: LocalListing = { language: entry.name, text: {}, images: {} };
    for (const [field, file] of TEXT_FILES) { const value = await text(join(folder, file)); if (value !== undefined) listing.text[field] = value; }
    const single = await images(imageFolder);
    for (const type of SINGLE_IMAGES) { const file = single.find(candidate => new RegExp(`[\\\\/]${type}\\.(png|jpe?g)$`, 'i').test(candidate)); if (file) listing.images[type] = [file]; }
    for (const type of SCREENSHOTS) { const files = await images(join(imageFolder, type)); if (files.length) listing.images[type] = files; }
    if (Object.keys(listing.text).length || Object.keys(listing.images).length) listings.push(listing);
  }
  return listings.sort((a, b) => a.language.localeCompare(b.language));
}

/** Checks Google Play's text limits and image counts before anything is sent. */
export async function validateListings(listings: LocalListing[]): Promise<void> {
  for (const listing of listings) {
    for (const [field, file, limit] of TEXT_FILES) {
      const value = listing.text[field];
      if (value !== undefined && [...value].length > limit) throw new Error(`${listing.language}/${file} has ${[...value].length} characters; Google Play allows ${limit}.`);
    }
    if (listing.text.video !== undefined && !/^https:\/\/(www\.)?(youtube\.com|youtu\.be)\//.test(listing.text.video)) throw new Error(`${listing.language}/video.txt must be a YouTube URL.`);
    for (const [type, files = []] of Object.entries(listing.images) as [ImageType, string[]][]) {
      if (files.length > MAX_SCREENSHOTS) throw new Error(`${listing.language} has ${files.length} ${type}; Google Play allows ${MAX_SCREENSHOTS}.`);
      for (const file of files) if ((await stat(file)).size > MAX_IMAGE_BYTES) throw new Error(`${file} is larger than 8 MB.`);
    }
  }
}

/** One line per language for confirmations, such as "en-US: title, full description; 4 phoneScreenshots, icon". */
export function describeListing(listing: LocalListing): string {
  const names: Record<keyof ListingText, string> = { title: 'title', shortDescription: 'short description', fullDescription: 'full description', video: 'video' };
  const fields = (Object.keys(listing.text) as (keyof ListingText)[]).map(field => names[field]);
  const pictures = (Object.entries(listing.images) as [ImageType, string[]][]).map(([type, files]) => (SCREENSHOTS as readonly string[]).includes(type) ? `${files.length} ${type}` : type);
  return `${listing.language}: ${[fields.join(', '), pictures.join(', ')].filter(Boolean).join('; ')}`;
}

/**
 * Updates the store listing in one Play edit. Text fields missing locally keep their current value in Play Console.
 * An image type present locally replaces all images of that type; types absent locally are left untouched.
 */
export async function syncListing(packageName: string, listings: LocalListing[], token: string,
  options: PlayApiOptions & { onStep?: (step: string) => void } = {}): Promise<ListingSyncResult> {
  await validateListings(listings);
  return withPlayEdit(packageName, token, { ...options, commit: true, onOpen: () => options.onStep?.('Opening edit'), onCommit: () => options.onStep?.('Committing') }, async edit => {
    let textUpdates = 0, imagesUploaded = 0;
    const current = new Map(((await edit.get<{ listings?: (ListingText & { language: string })[] }>('listings')).listings ?? []).map(listing => [listing.language, listing]));
    for (const listing of listings) {
      const language = encodeURIComponent(listing.language);
      if (Object.keys(listing.text).length) {
        const merged = { ...current.get(listing.language), ...listing.text, language: listing.language };
        if (!merged.title) throw new Error(`${listing.language} is not on the Play listing yet, so it needs a title.txt.`);
        options.onStep?.(`Updating ${listing.language} text`);
        await edit.put(`listings/${language}`, merged); textUpdates++;
      }
      for (const [type, files] of Object.entries(listing.images) as [ImageType, string[]][]) {
        options.onStep?.(`Replacing ${listing.language} ${type}`);
        await edit.delete(`listings/${language}/${type}`);
        for (const file of files) {
          await edit.upload(`listings/${language}/${type}?uploadType=media`, await readFile(file), /\.png$/i.test(extname(file)) ? 'image/png' : 'image/jpeg');
          imagesUploaded++;
        }
      }
    }
    return { languages: listings.map(listing => listing.language), textUpdates, imagesUploaded };
  });
}
