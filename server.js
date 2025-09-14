import 'dotenv/config'; // Load environment variables
import express from 'express';
import { GoogleGenAI } from '@google/genai';
import * as fs from 'node:fs';
import cors from 'cors'; // Import cors
import { google } from 'googleapis'; // Import googleapis
import sharp from 'sharp'; // Import sharp for image processing

const app = express();
const port = 3000;

// Google Drive API setup
const CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI || 'http://localhost:3000/auth/google/callback'; // Default for local development

const oauth2Client = new google.auth.OAuth2(
  CLIENT_ID,
  CLIENT_SECRET,
  REDIRECT_URI
);

// Global variable to store authenticated Drive client
let driveClient;

// Endpoint to initiate Google authentication
app.get('/auth/google', (req, res) => {
  const scopes = [
    'https://www.googleapis.com/auth/drive.file', // Allows access to files created or opened by the app
    'https://www.googleapis.com/auth/userinfo.email',
    'https://www.googleapis.com/auth/userinfo.profile',
  ];

  const authorizationUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline', // Request a refresh token
    scope: scopes,
    include_granted_scopes: true
  });
  res.redirect(authorizationUrl);
});

// Endpoint to handle Google OAuth callback
app.get('/auth/google/callback', async (req, res) => {
  const { code } = req.query;
  try {
    const { tokens } = await oauth2Client.getToken(code);
    oauth2Client.setCredentials(tokens);
    driveClient = google.drive({ version: 'v3', auth: oauth2Client });
    console.log('Successfully authenticated with Google Drive!');
    res.send('Authentication successful! You can close this tab.');
  } catch (error) {
    console.error('Error during Google Drive authentication:', error);
    res.status(500).send('Authentication failed.');
  }
});

app.use(express.json());
app.use(cors()); // Enable CORS for all routes

const API_KEY = "AIzaSyArCZNz11oAxLw8xC74pHhjGnomjP6gdXI"; // Replace with your actual API key
const ai = new GoogleGenAI({ apiKey: API_KEY });

app.post('/generate-image', async (req, res) => {
  const { prompt, numberOfImages = 1 } = req.body;

  if (!prompt) {
    return res.status(400).json({ error: 'Prompt is required' });
  }

  try {
    const response = await ai.models.generateImages({
      model: 'imagen-4.0-generate-001',
      prompt: prompt,
      config: {
        numberOfImages: numberOfImages,
      },
    });

    const generatedImagesData = [];
    let idx = 1;
    for (const generatedImage of response.generatedImages) {
      let imgBytes = generatedImage.image.imageBytes;
      // For a web server, it's better to send base64 data directly
      generatedImagesData.push(imgBytes);
      // Optionally save to disk on the server side if needed
      // const buffer = Buffer.from(imgBytes, "base64");
      // fs.writeFileSync(`imagen-${idx}.png`, buffer);
      idx++;
    }
    res.json({ images: generatedImagesData });

  } catch (error) {
    console.error('Error generating image:', error);
    res.status(500).json({ error: error.message });
  }
});

// Endpoint to upload an image to Google Drive
app.post('/upload-to-drive', async (req, res) => {
  if (!driveClient) {
    return res.status(401).send('Google Drive not authenticated. Please authenticate first.');
  }

  const { filename, mimeType, data } = req.body; // data should be base64 encoded image
  if (!filename || !mimeType || !data) {
    return res.status(400).send('Missing filename, mimeType, or data for upload.');
  }

  try {
    const buffer = Buffer.from(data, 'base64');
    const response = await driveClient.files.create({
      requestBody: {
        name: filename,
        mimeType: mimeType,
      },
      media: {
        mimeType: mimeType,
        body: buffer,
      },
    });
    res.status(200).json({ fileId: response.data.id, fileName: response.data.name, message: 'File uploaded to Google Drive successfully!' });
  } catch (error) {
    console.error('Error uploading file to Google Drive:', error);
    res.status(500).send('Failed to upload file to Google Drive.');
  }
});

// Endpoint for image editing
app.post('/edit-image', async (req, res) => {
  const { imageData, edits } = req.body; // imageData is base64, edits is an object of operations
  if (!imageData || !edits) {
    return res.status(400).send('Missing image data or editing instructions.');
  }

  try {
    let imageBuffer = Buffer.from(imageData, 'base64');
    let sharpImage = sharp(imageBuffer);

    if (edits.grayscale) {
      sharpImage = sharpImage.grayscale();
    }
    if (edits.resize) {
      const { width, height } = edits.resize;
      sharpImage = sharpImage.resize(width, height);
    }
    if (edits.rotate) {
      sharpImage = sharpImage.rotate(edits.rotate);
    }
    // Add more editing options as needed

    const editedImageBuffer = await sharpImage.toBuffer();
    const editedImageBase64 = editedImageBuffer.toString('base64');

    res.status(200).json({ editedImage: editedImageBase64 });

  } catch (error) {
    console.error('Error editing image:', error);
    res.status(500).send('Failed to edit image.');
  }
});

// Endpoint for generative image editing with a prompt
app.post('/generative-edit-image', async (req, res) => {
  const { imageData, prompt } = req.body; // imageData is base64, prompt is text
  if (!imageData || !prompt) {
    return res.status(400).send('Missing image data or prompt for generative editing.');
  }

  try {
    const imageParts = [{
      inlineData: {
        mimeType: imageData.split(',')[0].split(':')[1].split(';')[0], // Dynamically extract MIME type
        data: imageData.split(',')[1], // Extract base64 part
      },
    }];

    const fullPrompt = [
      { text: prompt },
      ...imageParts
    ];

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash-image-preview',
      contents: fullPrompt,
    });

    let generatedImageBase64 = null;
    for (const part of response.candidates[0].content.parts) {
      if (part.inlineData && part.inlineData.mimeType.startsWith('image/')) {
        generatedImageBase64 = `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
        break;
      }
    }

    if (generatedImageBase64) {
      res.status(200).json({ editedImage: generatedImageBase64 });
    } else {
      res.status(500).send('Generative image editing failed: No image returned.');
    }

  } catch (error) {
    console.error('Error during generative image editing:', error);
    res.status(500).send(`Generative image editing failed: ${error.message}`);
  }
});

app.listen(port, () => {
  console.log(`Server listening at http://localhost:${port}`);
});