import { app } from "@azure/functions";
import { ComputerVisionClient } from "@azure/cognitiveservices-computervision";
import { ApiKeyCredentials } from "@azure/ms-rest-js";
import Busboy from "busboy";
import { nutritionMap } from "../nutritionMap.js";

app.http("analyse", {
  methods: ["POST", "OPTIONS"],
  authLevel: "anonymous",
  handler: async (request, context) => {
    context.log("Analyse function triggered");

    // ---- CORS ----
    if (request.method === "OPTIONS") {
      return {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "*"
        }
      };
    }

    const endpoint = process.env.VISION_ENDPOINT;
    const key = process.env.VISION_KEY;

    const client = new ComputerVisionClient(
      new ApiKeyCredentials({
        inHeader: { "Ocp-Apim-Subscription-Key": key }
      }),
      endpoint
    );

    // ---- Read body ----
    const bodyBuffer = Buffer.from(await request.arrayBuffer());

    // ---- Parse upload ----
    const busboy = Busboy({
      headers: { "content-type": request.headers.get("content-type") }
    });

    const imageChunks = [];

    await new Promise((resolve, reject) => {
      busboy.on("file", (_, file) => {
        file.on("data", d => imageChunks.push(d));
      });
      busboy.on("finish", resolve);
      busboy.on("error", reject);
      busboy.end(bodyBuffer);
    });

    if (!imageChunks.length) {
      return { status: 400, body: "No image uploaded" };
    }

    const imageBuffer = Buffer.concat(imageChunks);

    // ---- Vision ----
    const visionResult = await client.analyzeImageInStream(imageBuffer, {
      visualFeatures: ["Tags"]
    });

    const tags = (visionResult.tags || []).map(t =>
      t.name.toLowerCase().trim()
    );

    context.log("VISION TAGS:", tags.join(", "));

    // ---- Mapping rules ----
    const conceptMap = {
      breakfast: "breakfast",
      meal: "generic meal",
      snack: "fast food",
      dish: "generic meal",
      drink: "drink",
      "fast food": "fast food"
    };

    let foods = tags
      .map(tag => conceptMap[tag])
      .filter(Boolean);

    // ---- FALLBACK if only generic food detected ----
    if (!foods.length && tags.includes("food")) {
      context.log("Fallback: generic meal");
      foods = ["generic meal"];
    }

    // ---- Build table ----
    let totalCalories = 0;
    let totalProtein = 0;
    let totalCarbs = 0;
    let totalFat = 0;

    const rows = foods.map(food => {
      const n = nutritionMap[food];
      totalCalories += n.calories;
      totalProtein += n.protein;
      totalCarbs += n.carbs;
      totalFat += n.fat;

      return `
        <tr>
          <td>${food}</td>
          <td>${n.calories}</td>
          <td>${n.protein}</td>
          <td>${n.carbs}</td>
          <td>${n.fat}</td>
        </tr>`;
    }).join("");

    const html = `
      <html>
        <head>
          <style>
            body { font-family: Arial; padding: 20px; }
            table { border-collapse: collapse; width: 100%; max-width: 700px; }
            th, td { border: 1px solid #ccc; padding: 8px; text-align: center; }
            th { background: #f4f4f4; }
            tfoot td { font-weight: bold; }
          </style>
        </head>
        <body>
          <h2>Nutrition Breakdown</h2>
          <table>
            <thead>
              <tr>
                <th>Food</th>
                <th>Calories</th>
                <th>Protein (g)</th>
                <th>Carbs (g)</th>
                <th>Fat (g)</th>
              </tr>
            </thead>
            <tbody>
              ${rows || "<tr><td colspan='5'>Food detected but not identifiable</td></tr>"}
            </tbody>
            <tfoot>
              <tr>
                <td>TOTAL</td>
                <td>${totalCalories}</td>
                <td>${totalProtein}</td>
                <td>${totalCarbs}</td>
                <td>${totalFat}</td>
              </tr>
            </tfoot>
          </table>
        </body>
      </html>
    `;

    return {
      status: 200,
      headers: {
        "Content-Type": "text/html",
        "Access-Control-Allow-Origin": "*"
      },
      body: html
    };
  }
});
