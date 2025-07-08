const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');

// Load environment variables from .env file
dotenv.config();

const app = express();
const port = process.env.PORT || 5000;

// Middleware
app.use(cors());
app.use(express.json());




const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.vinhwjm.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
    serverApi: {
        version: ServerApiVersion.v1,
        strict: true,
        deprecationErrors: true,
    }
});

async function run() {
    try {
        // Connect the client to the server	(optional starting in v4.7)
        await client.connect();
        const database = client.db('localMarket');
        const productCollection = database.collection('products');


        // GET: Get All Products 
        app.get('/products', async (req, res) => {
            try {
                const products = await productCollection.find().toArray();
                res.send(products);
            } catch (error) {
                res.status(500).send({ error: 'Failed to fetch products' });
            }
        });

        // Get single product by id
        app.get('/products/:id', async (req, res) => {
            const { id } = req.params;

            // ✅ Validate ObjectId before using it
            if (!ObjectId.isValid(id)) {
                return res.status(400).send({ message: 'Invalid product ID' });
            }

            try {
                const query = { _id: new ObjectId(id) };
                const product = await productCollection.findOne(query);

                if (!product) {
                    return res.status(404).send({ message: 'Product not found' });
                }

                res.send(product);
            } catch (error) {
                console.error('❌ Error fetching product:', error.message);
                res.status(500).send({ message: 'Failed to fetch product' });
            }
        });


        // ✅ POST: Add New Product
        app.post('/products', async (req, res) => {
            try {
                const product = req.body;
                // product.createdAt = new Date();
                const result = await productCollection.insertOne(product);
                res.status(201).send(result);
            } catch (error) {
                console.error('Error adding product:', error);
                res.status(500).send({ error: 'Internal Server Error' });
            }
        });

        // Update product by id
        app.put('/products/:id', async (req, res) => {
            try {
                const { id } = req.params;

                // validate ObjectId
                if (!ObjectId.isValid(id)) {
                    return res.status(400).send({ message: 'Invalid product ID' });
                }

                const updatedProduct = req.body;

                const filter = { _id: new ObjectId(id) };
                const updateDoc = {
                    $set: {
                        vendorEmail: updatedProduct.vendorEmail,
                        vendorName: updatedProduct.vendorName,
                        marketName: updatedProduct.marketName,
                        marketDescription: updatedProduct.marketDescription,
                        date: updatedProduct.date,
                        itemName: updatedProduct.itemName,
                        image: updatedProduct.image,
                        pricePerUnit: updatedProduct.pricePerUnit,
                        priceHistory: updatedProduct.priceHistory || [],
                        itemDescription: updatedProduct.itemDescription || '',
                    },
                };

                const result = await productCollection.updateOne(filter, updateDoc);
                res.send(result);
            } catch (error) {
                console.error('❌ Error updating product:', error.message); // important!
                res.status(500).send({ message: 'Internal server error' });
            }
        });


        // DELETE: Delete a product by ID
        app.delete('/products/:id', async (req, res) => {
            try {
                const { id } = req.params;
                const result = await productCollection.deleteOne({ _id: new ObjectId(id) });

                if (result.deletedCount === 1) {
                    res.send({ message: 'Product deleted successfully', deletedCount: 1 });
                } else {
                    res.status(404).send({ error: 'Product not found' });
                }
            } catch (error) {
                console.error('Error deleting product:', error);
                res.status(500).send({ error: 'Failed to delete product' });
            }
        });




        // Send a ping to confirm a successful connection
        await client.db("admin").command({ ping: 1 });
        console.log("Pinged your deployment. You successfully connected to MongoDB!");
    } finally {
        // Ensures that the client will close when you finish/error
        // await client.close();
    }
}
run().catch(console.dir);



// Sample route
app.get('/', (req, res) => {
    res.send('Local Market Server is running');
});

// Start the server
app.listen(port, () => {
    console.log(`Server is listening on port ${port}`);
});