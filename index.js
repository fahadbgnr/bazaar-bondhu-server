const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const admin = require("firebase-admin");

// Load environment variables from .env file
dotenv.config();
const stripe = require('stripe')(process.env.PAYMENT_GATEWAY_KEY);

const app = express();
const port = process.env.PORT || 5000;

// Middleware
app.use(cors());
app.use(express.json());


const decodedKey = Buffer.from(process.env.FB_SERVICE_KEY, 'base64').toString('utf8')
const serviceAccount = JSON.parse(decodedKey);

admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
});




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
        // await client.connect();
        const database = client.db('localMarket');
        const usersCollection = database.collection('users')
        const productCollection = database.collection('products');
        const advertisementsCollection = database.collection('advertisements');
        const reviewsCollection = database.collection('reviews');
        const paymentsCollection = database.collection('payments');
        const watchlistCollection = database.collection('watchlist');


        // custom middlewares
        const verifyFBToken = async (req, res, next) => {
            const authHeader = req.headers.authorization;
            if (!authHeader) {
                return res.status(401).send({ message: 'unauthorized access' })
            }
            const token = authHeader.split(' ')[1];
            if (!token) {
                return res.status(401).send({ message: 'unauthorized access' })
            }

            // verify the token
            try {
                const decoded = await admin.auth().verifyIdToken(token);
                req.decoded = decoded;
                next();
            }
            catch (error) {
                return res.status(403).send({ message: 'forbidden access' })
            }
        }

        const verifyAdmin = async (req, res, next) => {
            const email = req.decoded.email;
            const query = { email }
            const user = await usersCollection.findOne(query);
            if (!user || user.role !== 'admin') {
                return res.status(403).send({ message: 'forbidden access' })
            }
            next();
        }

        const verifyVendor = async (req, res, next) => {
            const email = req.decoded.email;
            const query = { email }
            const user = await usersCollection.findOne(query);
            if (!user || user.role !== 'vendor') {
                return res.status(403).send({ message: 'forbidden access' })
            }
            next();
        }



        // GET: Get All Products 

        app.get('/products', async (req, res) => {
            try {
                const { vendorEmail, status, startDate, endDate, sort, page = 1, limit = 9 } = req.query;

                const query = {};

                if (vendorEmail) {
                    query.vendorEmail = vendorEmail;
                }

                if (status) {
                    query.status = status;
                }

                if (startDate || endDate) {
                    query.date = {};
                    if (startDate) query.date.$gte = startDate;
                    if (endDate) query.date.$lte = endDate;
                }

                let sortOption = {};
                if (sort === 'price_asc') sortOption.pricePerUnit = 1;
                else if (sort === 'price_desc') sortOption.pricePerUnit = -1;
                else if (sort === 'date_asc') sortOption.date = 1;
                else if (sort === 'date_desc') sortOption.date = -1;

                // convert page and limit to integers
                const pageNum = parseInt(page);
                const limitNum = parseInt(limit);
                const skip = (pageNum - 1) * limitNum;

                // get total count for pagination
                const totalCount = await productCollection.countDocuments(query);

                // fetch paginated results
                const products = await productCollection
                    .find(query)
                    .sort(sortOption)
                    .skip(skip)
                    .limit(limitNum)
                    .toArray();

                const totalPages = Math.ceil(totalCount / limitNum);

                res.send({
                    products,
                    totalPages,
                    currentPage: pageNum,
                    totalCount
                });
            } catch (error) {
                console.error('Error fetching products:', error);
                res.status(500).send({ message: 'Internal server error' });
            }
        });
        // PATCH /products/:id/reject
        app.patch('/products/:id/reject', verifyFBToken, verifyAdmin, async (req, res) => {
            const { id } = req.params;
            const { rejectionReason, rejectionFeedback } = req.body;

            if (!rejectionReason || !rejectionFeedback) {
                return res.status(400).send({ message: "Rejection reason & feedback required" });
            }

            try {
                const result = await productCollection.updateOne(
                    { _id: new ObjectId(id) },
                    {
                        $set: {
                            status: "rejected",
                            rejectionReason,
                            rejectionFeedback,
                            rejectedAt: new Date()
                        }
                    }
                );

                res.send({ message: "Product rejected", result });
            } catch (error) {
                console.error('Error rejecting product:', error);
                res.status(500).send({ message: "Failed to reject product" });
            }
        });


        // GET /items - grouped price list by itemName

        app.get('/items', verifyFBToken, async (req, res) => {
            try {
                const items = await productCollection
                    .aggregate([
                        // { $match: { status: 'approved' } },
                        { $group: { _id: '$itemName' } },
                        { $project: { name: '$_id', _id: 0 } }
                    ])
                    .toArray();

                res.send(items); // Example: [{ name: 'Onion' }, { name: 'Potato' }]
            } catch (error) {
                console.error('Error fetching items:', error);
                res.status(500).send({ message: 'Server error' });
            }
        });

        // Get user's watchlist products
        app.get('/watchlist', verifyFBToken, async (req, res) => {
            const email = req.query.email;
            if (!email) return res.status(400).send({ message: 'Email required' });

            try {
                const user = await usersCollection.findOne({ email });
                if (!user || !user.watchlist || user.watchlist.length === 0) {
                    return res.send([]);
                }

                const productIds = user.watchlist.map(id => new ObjectId(id));
                const products = await productCollection.find({ _id: { $in: productIds } }).toArray();

                res.send(products);
            } catch (error) {
                res.status(500).send({ message: 'Server error' });
            }
        });

        // GET /price-trends/:itemName
        app.get('/price-trends/:itemName', verifyFBToken, async (req, res) => {
            const itemName = req.params.itemName;

            try {
                const products = await productCollection
                    .find({ itemName })
                    // .find({ itemName, status: 'approved' })
                    .toArray();

                res.send(products);
            } catch (error) {
                console.error('Error fetching price trends:', error);
                res.status(500).send({ message: 'Server error' });
            }
        });

        // GET /products/:id/reviews
        app.get('/products/:id/reviews', async (req, res) => {
            const { id } = req.params;
            try {
                const reviews = await reviewsCollection.find({ productId: new ObjectId(id) }).sort({ date: -1 }).toArray();
                res.send(reviews);
            } catch (error) {
                res.status(500).send({ message: 'Failed to fetch reviews' });
            }
        });

        // GET /products/:id/price-history?date=YYYY-MM-DD
        app.get('/products/:id/price-history', async (req, res) => {
            const { id } = req.params;
            const { date } = req.query;


            if (!date) return res.status(400).send({ message: 'Date is required' });

            try {
                const product = await productCollection.findOne(
                    { _id: new ObjectId(id) },
                    { projection: { items: 1, date: 1, marketName: 1, itemName: 1 } }
                );

                if (!product) return res.status(404).send({ message: 'Product not found' });

                // ✅ Match string date directly
                const matchedProduct = await productCollection.findOne({
                    marketName: product.marketName,
                    itemName: product.itemName,
                    date: date  // direct string match
                });

                if (!matchedProduct || !matchedProduct.priceHistory) {
                    return res.send([]);
                }

                // Find historical prices matching the date from priceHistory array
                const matchedHistory = matchedProduct.priceHistory.filter(ph => ph.date === date);

                // Optional: format for chart
                const chartData = matchedHistory.map(ph => ({
                    itemName: product.itemName,
                    price: ph.price,
                }));

                res.send(chartData);
            } catch (error) {
                console.error(error);
                res.status(500).send({ message: 'Error fetching price history' });
            }
        });





        // GET: Approved & recent products (limit 6)
        app.get('/approved-products', verifyFBToken, async (req, res) => {
            try {
                const today = new Date();
                today.setHours(0, 0, 0, 0); // midnight

                const recentDate = today.toISOString().split('T')[0]; // YYYY-MM-DD

                const products = await productCollection
                    .find({ status: 'approved', date: { $gte: recentDate } })
                    .sort({ date: -1 }) // latest first
                    .limit(6)
                    .toArray();

                res.send(products);
            } catch (error) {
                res.status(500).send({ error: 'Failed to fetch approved products' });
            }
        });


        // Get single product by id
        app.get('/products/:id', verifyFBToken, async (req, res) => {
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


        // Get all ads for a vendor
        app.get('/advertisements', verifyFBToken, async (req, res) => {
            try {
                const vendorEmail = req.query.vendorEmail;
                if (!vendorEmail) {
                    return res.status(400).send({ message: 'Vendor email is required' });
                }

                const ads = await advertisementsCollection
                    .find({ vendorEmail })
                    .toArray();

                res.send(ads);
            } catch (error) {
                console.error('❌ Error fetching advertisements:', error.message);
                res.status(500).send({ message: 'Failed to fetch advertisements' });
            }
        });

        // GET: Get All Advertisements (Admin)
        app.get('/all-advertisements', verifyFBToken, async (req, res) => {
            try {
                const ads = await advertisementsCollection.find().toArray();
                res.send(ads);
            } catch (error) {
                console.error('Error fetching advertisements:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });

        // / PATCH: Update Advertisement Status (Approve/Reject)
        app.patch('/advertisements/:id/status', verifyFBToken, verifyAdmin, async (req, res) => {
            const { id } = req.params;
            const { status } = req.body;

            if (!['approved', 'rejected', 'pending'].includes(status)) {
                return res.status(400).send({ message: 'Invalid status value' });
            }

            try {
                const result = await advertisementsCollection.updateOne(
                    { _id: new ObjectId(id) },
                    { $set: { status } }
                );

                if (result.modifiedCount === 0) {
                    return res.status(404).send({ message: 'Advertisement not found or already in this status' });
                }

                res.send({ message: `Advertisement marked as ${status}`, modifiedCount: result.modifiedCount });
            } catch (error) {
                console.error('Error updating advertisement status:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });


        // Example backend route (Express)
        app.get('/admin-stats', async (req, res) => {
            try {
                const totalUsers = await usersCollection.countDocuments();
                const admins = await usersCollection.countDocuments({ role: 'admin' });
                const vendor = await usersCollection.countDocuments({ role: 'vendor' });
                const regularUsers = await usersCollection.countDocuments({ role: 'user' });

                const approvedProducts = await productCollection.countDocuments({ status: 'approved' });
                const rejectedProducts = await productCollection.countDocuments({ status: 'rejected' });

                res.send({
                    users: {
                        total: totalUsers,
                        admin: admins,
                        vendor: vendor,
                        user: regularUsers,
                    },
                    products: {
                        approved: approvedProducts,
                        rejected: rejectedProducts,
                    },
                });
            } catch (error) {
                console.error(error);
                res.status(500).send({ message: 'Server Error' });
            }
        });

        app.get('/advertisements/current', async (req, res) => {
            try {
                const ads = await advertisementsCollection
                    .find({ status: 'approved' })
                    .sort({ createdAt: -1 })
                    .toArray();
                res.send(ads);
            } catch (error) {
                console.error('Failed to fetch advertisements:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });

        // GET /orders - get all orders (admin only)
        app.get('/admin/all-orders', verifyFBToken, async (req, res) => {
            try {
                // Optionally, check for admin role using req.decoded
                const allOrders = await paymentsCollection
                    .find({})
                    .sort({ paid_at: -1 })
                    .toArray();

                res.send(allOrders);
            } catch (error) {
                console.error('Error fetching all orders:', error);
                res.status(500).send({ message: 'Failed to fetch all orders' });
            }
        });

        // GET /products-latest
        app.get('/products-latest', async (req, res) => {
            try {
                const today = new Date();
                today.setHours(23, 59, 59, 999);
                const todayStr = today.toISOString().split('T')[0];

                const products = await productCollection
                    .find({
                        status: 'approved',
                        date: { $lte: todayStr }
                    })
                    .sort({ date: -1 })
                    .limit(6)
                    .toArray();

                res.send(products);
            } catch (error) {
                console.error('Failed to fetch latest products:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });





        // ✅ GET: Vendor Dashboard Stats
        app.get('/vendor-stats', verifyFBToken, async (req, res) => {
            try {
                const vendorEmail = req.decoded.email;

                if (!vendorEmail) {
                    return res.status(400).send({ message: 'Vendor email is required' });
                }

                const [productCount, adCount] = await Promise.all([
                    productCollection.countDocuments({ vendorEmail }),
                    advertisementsCollection.countDocuments({ vendorEmail }),
                ]);

                res.send({
                    email: vendorEmail,
                    productsAdded: productCount,
                    advertisementsCreated: adCount,
                });

            } catch (error) {
                console.error('❌ Error fetching vendor stats:', error);
                res.status(500).send({ message: 'Internal server error' });
            }
        });

        // POST /products/:id/reviews
        app.post('/products/:id/reviews', verifyFBToken, async (req, res) => {
            const { id } = req.params;
            const { userName, userEmail, rating, comment } = req.body;

            if (!rating || rating < 1 || rating > 5) {
                return res.status(400).send({ message: 'Rating must be between 1 and 5' });
            }

            try {
                const newReview = {
                    productId: new ObjectId(id),
                    userName,
                    userEmail,
                    rating,
                    comment,
                    date: new Date(),
                };
                await reviewsCollection.insertOne(newReview);
                res.send({ message: 'Review submitted' });
            } catch (error) {
                res.status(500).send({ message: 'Internal server error' });
            }
        });

        app.post('/watchlist', verifyFBToken, async (req, res) => {
            const { userEmail, productId } = req.body;

            if (!userEmail || !productId) {
                return res.status(400).send({ message: 'userEmail and productId are required' });
            }
            const user = await usersCollection.findOne({ email: userEmail });
            if (!user) return res.status(404).send({ message: 'User not found' });


            if (user.role === 'admin' || user.role === 'vendor') {
                return res.status(403).send({ message: 'Admins and vendors cannot add to watchlist' });
            }

            try {

                const result = await usersCollection.updateOne(
                    { email: userEmail },
                    { $addToSet: { watchlist: productId } }
                );

                res.send({ message: 'Added to watchlist', modifiedCount: result.modifiedCount });
            } catch (error) {
                console.error('Error adding to watchlist:', error);
                res.status(500).send({ message: 'Failed to add to watchlist' });
            }
        });


        // Add product to user's watchlist
        app.post('/watchlist/:productId', verifyFBToken, async (req, res) => {
            const { productId } = req.params;
            const { email } = req.query;

            if (!email) return res.status(400).send({ message: 'Email required' });

            try {
                const user = await usersCollection.findOne({ email });

                if (!user) return res.status(404).send({ message: 'User not found' });

                // avoid duplicate entry
                const updated = await usersCollection.updateOne(
                    { email },
                    { $addToSet: { watchlist: productId } } // add if not already present
                );

                res.send({ message: 'Added to watchlist', updatedCount: updated.modifiedCount });
            } catch (err) {
                res.status(500).send({ message: 'Failed to add to watchlist' });
            }
        });

        // admin
        app.get("/users/search", verifyFBToken, verifyAdmin, async (req, res) => {
            const emailQuery = req.query.email;
            if (!emailQuery) {
                return res.status(400).send({ message: "Missing email query" });
            }

            const regex = new RegExp(emailQuery, "i"); // case-insensitive partial match

            try {
                const users = await usersCollection
                    .find({ email: { $regex: regex } })
                    .limit(10)
                    .toArray();
                res.send(users);
            } catch (error) {
                console.error("Error searching users", error);
                res.status(500).send({ message: "Error searching users" });
            }
        });

        app.patch("/users/:id/role", verifyFBToken, verifyAdmin, async (req, res) => {
            const { id } = req.params;
            const { role } = req.body;

            if (!["admin", "vendor", "user"].includes(role)) {
                return res.status(400).send({ message: "Invalid role" });
            }

            try {
                const result = await usersCollection.updateOne(
                    { _id: new ObjectId(id) },
                    { $set: { role } }
                );
                res.send({ message: `User role updated to ${role}`, result });
            } catch (error) {
                console.error("Error updating user role", error);
                res.status(500).send({ message: "Failed to update user role" });
            }
        });

        // GET: Get user role by email
        app.get('/users/:email/role', verifyFBToken, async (req, res) => {
            try {
                const email = req.params.email;

                if (!email) {
                    return res.status(400).send({ message: 'Email is required' });
                }

                const user = await usersCollection.findOne({ email });

                if (!user) {
                    return res.status(404).send({ message: 'User not found' });
                }

                res.send({ role: user.role || 'user' });
            } catch (error) {
                console.error('Error getting user role:', error);
                res.status(500).send({ message: 'Failed to get role' });
            }
        });

        // user
        app.get('/users', verifyFBToken, verifyAdmin, async (req, res) => {
            try {
                const search = req.query.search;
                const query = search
                    ? {
                        $or: [
                            { email: { $regex: search, $options: 'i' } },
                            { displayName: { $regex: search, $options: 'i' } },
                            { name: { $regex: search, $options: 'i' } }
                        ]
                    }
                    : {};

                const users = await usersCollection.find(query).toArray();
                res.send(users);
            } catch (error) {
                console.error("Error fetching users:", error);
                res.status(500).send({ message: "Failed to fetch users" });
            }
        });



        app.post('/users', async (req, res) => {
            const email = req.body.email;
            const userExists = await usersCollection.findOne({ email })
            if (userExists) {
                // update last log in
                return res.status(200).send({ message: 'User already exists', inserted: false });
            }
            const user = req.body;
            const result = await usersCollection.insertOne(user);
            res.send(result);
        })



        // Add new advertisement
        app.post('/advertisements', verifyFBToken, async (req, res) => {
            try {
                const ad = req.body;

                // Validate required fields
                if (!ad.title || !ad.description || !ad.image || !ad.vendorEmail) {
                    return res.status(400).send({ message: 'Missing required fields' });
                }

                ad.status = ad.status || 'pending';

                const result = await advertisementsCollection.insertOne(ad);
                res.status(201).send({ acknowledged: result.acknowledged, insertedId: result.insertedId });
            } catch (error) {
                console.error('❌ Error adding advertisement:', error.message);
                res.status(500).send({ message: 'Failed to add advertisement' });
            }
        });



        // ✅ POST: Add New Product (Only for vendors)
        app.post('/products', verifyFBToken, verifyVendor, async (req, res) => {
            try {
                const requesterEmail = req.decoded.email;

                // 🔎 Step 2: Check if user is vendor
                const user = await usersCollection.findOne({ email: requesterEmail });

                if (!user || user.role !== 'vendor') {
                    return res.status(403).send({ message: 'Only vendors can add products' });
                }

                // ✅ Step 3: Insert product
                const product = req.body;

                // Optional: You can auto-set vendorEmail to prevent spoofing
                product.vendorEmail = requesterEmail;
                product.status = 'pending'; // Default status
                // product.date = new Date(product.date); // Ensure date is in Date format

                const result = await productCollection.insertOne(product);
                res.status(201).send({ message: 'Product added successfully', insertedId: result.insertedId });
            } catch (error) {
                console.error('Error adding product:', error);
                res.status(500).send({ message: 'Internal server error' });
            }
        });
        // Update product by id
        app.put('/products/:id', verifyFBToken, async (req, res) => {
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

        // Update advertisement (only by owner)
        app.put('/advertisements/:id', verifyFBToken, async (req, res) => {
            try {
                const { id } = req.params;
                const updateData = req.body;

                if (!ObjectId.isValid(id)) {
                    return res.status(400).send({ message: 'Invalid advertisement ID' });
                }

                const existingAd = await advertisementsCollection.findOne({ _id: new ObjectId(id) });
                if (!existingAd) {
                    return res.status(404).send({ message: 'Advertisement not found' });
                }

                // Check ownership
                if (existingAd.vendorEmail !== updateData.vendorEmail) {
                    return res.status(403).send({ message: 'Not authorized to update this advertisement' });
                }

                const updateDoc = {
                    $set: {
                        title: updateData.title,
                        description: updateData.description,
                        image: updateData.image,
                        status: updateData.status || existingAd.status,
                    },
                };

                const result = await advertisementsCollection.updateOne({ _id: new ObjectId(id) }, updateDoc);

                if (result.modifiedCount === 0) {
                    return res.status(400).send({ message: 'No changes made to the advertisement' });
                }

                res.send({ acknowledged: result.acknowledged, modifiedCount: result.modifiedCount });
            } catch (error) {
                console.error('❌ Error updating advertisement:', error.message);
                res.status(500).send({ message: 'Failed to update advertisement' });
            }
        });

        // ✅ PATCH: Update Product Status (Approve / Reject)
        app.patch('/products/:id/status', verifyFBToken, async (req, res) => {
            const { id } = req.params;
            const { status } = req.body;

            if (!['approved', 'rejected', 'pending'].includes(status)) {
                return res.status(400).send({ message: 'Invalid status value' });
            }

            try {
                const result = await productCollection.updateOne(
                    { _id: new ObjectId(id) },
                    { $set: { status } }
                );

                if (result.modifiedCount === 0) {
                    return res.status(404).send({ message: 'Product not found or already in this status' });
                }


                res.send({ message: `Product marked as ${status}`, modifiedCount: result.modifiedCount });
            } catch (error) {
                console.error('Error updating product status:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });



        // Remove product from user's watchlist
        app.delete('/watchlist/:productId', verifyFBToken, async (req, res) => {
            const { productId } = req.params;
            const { email } = req.query;

            if (!email) return res.status(400).send({ message: 'Email required' });

            try {
                const updated = await usersCollection.updateOne(
                    { email },
                    { $pull: { watchlist: productId } }
                );

                res.send({ message: 'Removed from watchlist', updatedCount: updated.modifiedCount });
            } catch (err) {
                res.status(500).send({ message: 'Failed to remove from watchlist' });
            }
        });


        // ✅ DELETE: Advertisement (Supports Admin & Vendor)
        app.delete('/advertisements/:id', verifyFBToken, async (req, res) => {
            try {
                const { id } = req.params;
                const requesterEmail = req.decoded.email;

                if (!ObjectId.isValid(id)) {
                    return res.status(400).send({ message: 'Invalid advertisement ID' });
                }

                const user = await usersCollection.findOne({ email: requesterEmail });
                if (!user) {
                    return res.status(403).send({ message: 'User not found or unauthorized' });
                }

                const ad = await advertisementsCollection.findOne({ _id: new ObjectId(id) });
                if (!ad) {
                    return res.status(404).send({ message: 'Advertisement not found' });
                }

                // ✅ Allow admin OR the original vendor to delete
                if (user.role !== 'admin' && ad.vendorEmail !== requesterEmail) {
                    return res.status(403).send({ message: 'Not authorized to delete this advertisement' });
                }

                const result = await advertisementsCollection.deleteOne({ _id: new ObjectId(id) });
                res.send({ message: 'Advertisement deleted successfully', deletedCount: result.deletedCount });
            } catch (error) {
                console.error('❌ Error deleting advertisement:', error.message);
                res.status(500).send({ message: 'Failed to delete advertisement' });
            }
        });

        // DELETE: Delete a product by ID
        app.delete('/products/:id', verifyFBToken, async (req, res) => {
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

        app.get('/watchlist', verifyFBToken, async (req, res) => {
            const email = req.query.email;
            if (req.decoded.email !== email) {
                return res.status(403).send({ message: 'forbidden access' });
            }
            const watchlist = await watchlistCollection.find({ email }).toArray();
            res.send(watchlist);
        });

        app.get('/payments', verifyFBToken, async (req, res) => {
            try {
                const userEmail = req.query.email;

                if (!userEmail) {
                    return res.status(400).send({ message: 'Email query parameter is required' });
                }

                console.log('decoded', req.decoded);

                if (!req.decoded || req.decoded.email !== userEmail) {
                    return res.status(403).send({ message: 'forbidden access' });
                }

                const payments = await paymentsCollection
                    .find({ email: userEmail })
                    .sort({ paid_at: -1 })
                    .toArray();

                res.send(payments);
            } catch (error) {
                console.error('Error fetching payment history:', error);
                res.status(500).send({ message: 'Failed to get payments' });
            }
        });

        // POST: Record payment and update parcel status
        app.post('/payments', async (req, res) => {
            try {
                const { id, email, amount, paymentMethod, transactionId, itemName, marketName } = req.body;


                const paymentDoc = {
                    id,
                    email,
                    amount,
                    itemName,
                    marketName,
                    paymentMethod,
                    transactionId,
                    paid_at_string: new Date().toISOString(),
                    paid_at: new Date(),
                };

                const paymentResult = await paymentsCollection.insertOne(paymentDoc);

                res.status(201).send({
                    message: 'Payment recorded successfully',
                    insertedId: paymentResult.insertedId,
                });

            } catch (error) {
                console.error('Payment processing failed:', error);
                res.status(500).send({ message: 'Failed to record payment' });
            }
        });


        app.post('/create-payment-intent', async (req, res) => {
            const amountInCents = req.body.amountInCents
            try {
                const paymentIntent = await stripe.paymentIntents.create({
                    amount: amountInCents, // Amount in cents
                    currency: 'usd',
                    payment_method_types: ['card'],
                });

                res.json({ clientSecret: paymentIntent.client_secret });
            } catch (error) {
                res.status(500).json({ error: error.message });
            }
        });




        // Send a ping to confirm a successful connection
        // await client.db("admin").command({ ping: 1 });
        // console.log("Pinged your deployment. You successfully connected to MongoDB!");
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