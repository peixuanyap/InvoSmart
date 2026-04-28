import axios from 'axios';
import dotenv from 'dotenv';
dotenv.config();

const BASE_URL = process.env.LHDN_BASE_URL;
const LHDN_CLIENT_ID = process.env.LHDN_CLIENT_ID;
const LHDN_CLIENT_SECRET1 = process.env.LHDN_CLIENT_SECRET1;
const LHDN_CLIENT_SECRET2 = process.env.LHDN_CLIENT_SECRET2;

let cachedToken = null;
let tokenExpiry = null;

export const getAccessToken = async () => {
    try {

        if (cachedToken && Date.now() < tokenExpiry) {
            return cachedToken;
        }

        const response = await axios.post(`${BASE_URL}/connect/token`, new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: LHDN_CLIENT_ID,
            client_secret: LHDN_CLIENT_SECRET1,
            scope: 'InvoicingAPI'
        }), {
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded'
            }
        });
        cachedToken = response.data.access_token;
        tokenExpiry = Date.now() + (response.data.expires_in * 1000);
        
        console.log('Token received');
        console.log('Token expiry:', tokenExpiry);

        return cachedToken;
    } catch (error) {
        console.error('Error fetching access token:', error);
        throw error;
    }
};

export const validateTaxpayer = async (tin, idType, idValue) => {
    const token = await getAccessToken();

    const response = await axios.get(
        `${BASE_URL}/api/v1.0/taxpayer/validate/${tin}`,
        {
            params: {
                idType: idType,
                idValue: idValue
            },
            headers: {
                'Authorization': `Bearer ${token}`,
                'Accept':'application/json'
            }
        }
    );

    return response.data;
};